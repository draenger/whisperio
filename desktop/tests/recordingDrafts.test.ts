import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** A recording must survive a quit or a crash at any moment. "Restart" here = fresh modules, same folder. */
let dir = ''
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from('w:' + s),
    decryptString: (b: Buffer) => b.toString().slice(2)
  }
}))
let encrypt = false
/** Simulates a full disk: writes to open files fail once this many bytes were written. */
const disk = vi.hoisted(() => ({ free: Infinity, held: '' }))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const full = (): never => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) }
  return {
    ...fs,
    writeSync: (fd: number, data: string | Buffer, ...rest: number[]) => {
      if (disk.free < data.length) full()
      disk.free -= data.length
      return (fs.writeSync as (...a: unknown[]) => number)(fd, data, ...rest)
    },
    writeFileSync: (path: string, data: string | Buffer, options?: object) => {
      if (disk.free < data.length) {
        fs.writeFileSync(path, '', options) // the name is created, the content does not fit
        full()
      }
      disk.free -= data.length
      fs.writeFileSync(path, data, options)
    },
    unlinkSync: (path: string) => {
      if (disk.held && path.endsWith(disk.held)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      const { size } = fs.statSync(path)
      fs.unlinkSync(path)
      disk.free += size
    }
  }
})
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => ({ encryptHistory: encrypt }), saveSettings: vi.fn() }))

type Drafts = typeof import('../src/main/recordingDrafts')
type Store = typeof import('../src/main/recordingStore')
let drafts: Drafts
let store: Store
const boot = async (): Promise<void> => {
  vi.resetModules()
  store = await import('../src/main/recordingStore')
  drafts = await import('../src/main/recordingDrafts')
}
const files = (): string[] => (existsSync(join(dir, 'drafts')) ? readdirSync(join(dir, 'drafts')) : [])
const piece = (n: number): Buffer => Buffer.alloc(600, `piece-${n} `)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wsp-drafts-'))
  encrypt = false
  disk.free = Infinity
  disk.held = ''
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await boot()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe.each([['plain', false], ['encrypted', true]])('recording interrupted by a quit (%s history)', (_n, sealed) => {
  beforeEach(() => { encrypt = sealed })

  it('is in the history after the next start, complete, and can be transcribed again', async () => {
    const before = Date.now()
    drafts.startDraft(1, 'dictation', 'openai')
    for (let n = 0; n < 5; n++) drafts.appendDraft(1, piece(n))
    expect(files()).toHaveLength(1)
    if (sealed) expect(readFileSync(join(dir, 'drafts', files()[0])).includes('piece-')).toBe(false)

    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    const [entry] = store.getRecordings()
    expect(entry).toMatchObject({ status: 'failed', provider: 'openai', error: drafts.INTERRUPTED_MESSAGE })
    expect(entry.timestamp).toBeGreaterThanOrEqual(before)
    expect(store.getRecordingAudio(entry.id)).toEqual(Buffer.concat([0, 1, 2, 3, 4].map(piece)))
    expect(files()).toEqual([])
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
  })

  it('does not count the pauses as its length, and the audio around them is whole', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60_000 })
    drafts.startDraft(1, 'conversation', 'deepgram')
    drafts.appendDraft(1, piece(0))
    vi.setSystemTime(Date.now() + 10_000)
    drafts.appendDraft(1, piece(1))
    vi.setSystemTime(Date.now() + 40_000)
    drafts.notePaused(1, 40_000)
    drafts.appendDraft(1, piece(2))
    vi.useRealTimers()
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    const [entry] = store.getRecordings()
    expect(store.getRecordingAudio(entry.id)).toEqual(Buffer.concat([0, 1, 2].map(piece)))
    // The file was written a minute after the start; 40 seconds of that were a pause.
    expect(entry.duration).toBeGreaterThanOrEqual(19)
    expect(entry.duration).toBeLessThanOrEqual(22)
  })

  it('keeps everything before a write that was cut off', async () => {
    drafts.startDraft(1, 'conversation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    appendFileSync(join(dir, 'drafts', files()[0]), Buffer.from([0, 0, 9, 9, 1, 2, 3]))
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    const [entry] = store.getRecordings()
    expect(entry.provider).toBe('conversation')
    expect(store.getRecordingAudio(entry.id)).toHaveLength(1200)
  })
})

describe('recording drafts', () => {
  it('are not imported when the recording was saved but the draft was not deleted in time', async () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    await store.saveRecording(piece(0), { duration: 1, provider: 'openai', id: drafts.draftId(1) })
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(store.getRecordings()).toHaveLength(1)
    expect(files()).toEqual([])
  })

  it('leave nothing behind when dropped, and ignore a late piece', () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.dropDraft(1)
    drafts.appendDraft(1, piece(1))
    expect(files()).toEqual([])
    expect(drafts.draftId(1)).toBeUndefined()
  })

  it('are deleted when there is no speech-length audio or the file is unreadable', async () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, Buffer.alloc(10))
    writeFileSync(join(dir, 'drafts', 'broken.part'), 'not a header\nxx')
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toEqual([])
    expect(store.getRecordings()).toEqual([])
  })

  it.each(['null\n', '5\nxx', '{}\nxx', '\n', ''])('a damaged file (%j) is deleted, not kept forever', async (content) => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0)) // makes the folder
    drafts.dropDraft(1)
    writeFileSync(join(dir, 'drafts', 'bad.part'), content)
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toEqual([])
  })

  it('stay on disk while the history cannot be written', async () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    await boot()
    // A sealed index without its key: the history is locked.
    store.getRecordingsDir()
    writeFileSync(join(dir, 'recordings', 'index.json'), JSON.stringify({ v: 1, alg: 'aes-256-gcm', iv: 'AA==', ct: 'AA==', tag: 'AA==' }))
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toHaveLength(1)
  })

  it('recovers at once when only the recording window died', async () => {
    drafts.startDraft(7, 'conversation', 'openai')
    drafts.appendDraft(7, piece(0))
    drafts.appendDraft(7, piece(1))
    expect(await drafts.recoverDraft(7)).toBe(true)
    expect(await drafts.recoverDraft(7)).toBe(false)
    expect(store.getRecordings()).toHaveLength(1)
  })

  it('"Delete all" removes leftovers but not the recording in progress', () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    writeFileSync(join(dir, 'drafts', 'old.part'), 'x')
    drafts.deleteLeftoverDrafts()
    expect(files()).toEqual([`${drafts.draftId(1)}.part`])
    drafts.dropDraft(1)
  })
})

describe('a safety copy that another program holds', () => {
  const leave = async (): Promise<void> => {
    drafts.startDraft(1, 'conversation', 'openai')
    for (const n of [0, 1]) drafts.appendDraft(1, piece(n))
    await boot()
    disk.held = '.part'
  }

  it('is counted by "Delete all", and the next start deletes it instead of bringing it back', async () => {
    await leave()
    expect(drafts.deleteLeftoverDrafts()).toBe(1)
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(0) // still held
    disk.held = ''
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toEqual([])
    expect(store.getRecordings()).toEqual([])
  })

  it('is counted when encryption is switched on', async () => {
    await leave()
    encrypt = true
    expect(drafts.sealDrafts()).toBe(1)
  })
})

describe('a full disk', () => {
  it('that is freed in time leaves one complete recording, not two', async () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    disk.free = 100
    drafts.appendDraft(1, piece(2))
    disk.free = Infinity
    drafts.appendDraft(1, piece(3)) // must not continue after a gap
    await store.saveRecording(Buffer.concat([0, 1, 2, 3].map(piece)), { duration: 1, provider: 'openai', id: drafts.draftId(1) })
    drafts.dropDraft(1)
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(store.getRecordings()).toHaveLength(1)
    expect(files()).toEqual([])
  })

  it('leaves no empty recording file, keeps what was written, and says whether there is any', async () => {
    drafts.startDraft(1, 'conversation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    disk.free = 100
    drafts.appendDraft(1, piece(2))
    await expect(store.saveRecording(piece(0), { duration: 1, provider: 'conversation', id: drafts.draftId(1) })).rejects.toThrow('no space')
    expect(readdirSync(join(dir, 'recordings')).filter((f) => f.endsWith('.webm'))).toEqual([])
    expect(drafts.releaseDraft(1)).toBe(true)
    disk.free = Infinity
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)

    disk.free = 0
    drafts.startDraft(2, 'conversation', 'openai')
    drafts.appendDraft(2, piece(0))
    expect(drafts.releaseDraft(2)).toBe(false)
  })
})

describe('a recording that the full disk took only a part of', () => {
  it('is gone for good when the person discards it later', async () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    expect(drafts.releaseDraft(1)).toBe(true)
    drafts.dropDraft(1)
    expect(files()).toEqual([])
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
  })
})

describe('changing the privacy settings while recording', () => {
  it('switching "Save recordings" off removes the dictation from disk, but not a conversation', () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.startDraft(2, 'conversation', 'openai')
    drafts.appendDraft(2, piece(0))
    drafts.dropDictationDrafts()
    drafts.appendDraft(1, piece(1))
    expect(files()).toEqual([`${drafts.draftId(2)}.part`])
    drafts.dropDraft(2)
  })

  it('switching encryption on seals what is already on disk and goes on sealed', async () => {
    drafts.startDraft(1, 'conversation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    encrypt = true
    drafts.sealDrafts()
    drafts.appendDraft(1, piece(2))
    expect(files()).toHaveLength(1)
    expect(readFileSync(join(dir, 'drafts', files()[0])).includes('piece-')).toBe(false)
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    expect(store.getRecordingAudio(store.getRecordings()[0].id)).toEqual(Buffer.concat([0, 1, 2].map(piece)))
  })

  it('"Delete all" also removes a recording that could not be saved', () => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.releaseDraft(1)
    drafts.deleteLeftoverDrafts()
    expect(files()).toEqual([])
  })
})

describe('"Delete all" during an encrypted dictation', () => {
  beforeEach(() => { encrypt = true })
  const erase = (): Promise<unknown> => store.deleteAllRecordings(drafts.rekeyOpenDrafts)

  it('erases the history, but the dictation in progress survives a crash', async () => {
    await store.saveRecording(piece(9), { duration: 1, provider: 'openai' })
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    await erase()
    drafts.appendDraft(1, piece(2))
    expect(readFileSync(join(dir, 'drafts', files()[0])).includes('piece-')).toBe(false)
    await boot()
    expect(store.getRecordings()).toEqual([])
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    expect(store.getRecordingAudio(store.getRecordings()[0].id)).toEqual(Buffer.concat([0, 1, 2].map(piece)))
  })

  it('and another hotkey still puts it in the history', async () => {
    await store.saveRecording(piece(9), { duration: 1, provider: 'openai' })
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    await erase()
    expect(await drafts.recoverDraft(1)).toBe(true)
    expect(files()).toEqual([])
  })
})

describe('"Delete all" on a full disk', () => {
  it.each([['plain', false], ['encrypted', true]])('leaves no audio and no text behind (%s)', async (_n, sealed) => {
    encrypt = sealed
    await store.saveRecording(piece(0), { duration: 1, provider: 'openai', transcription: 'a secret sentence', status: 'completed' })
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.releaseDraft(1)
    disk.free = 0
    await store.deleteAllRecordings(drafts.rekeyOpenDrafts)
    drafts.deleteLeftoverDrafts()
    disk.free = Infinity
    expect(files()).toEqual([])
    expect(readdirSync(join(dir, 'recordings')).filter((f) => f !== 'index.json')).toEqual([])
    await boot()
    expect(store.getRecordings()).toEqual([])
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
  })

  it('a failed write of the index leaves no temporary file', async () => {
    await store.saveRecording(piece(0), { duration: 1, provider: 'openai' })
    disk.free = 0
    await expect(store.updateRecording(store.getRecordings()[0].id, { transcription: 'x' })).rejects.toThrow()
    disk.free = Infinity
    expect(readdirSync(join(dir, 'recordings')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})

describe('the part of a recording that could not be saved', () => {
  const leavePart = (kind: 'dictation' | 'conversation'): void => {
    drafts.startDraft(1, kind, 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.appendDraft(1, piece(1))
    drafts.releaseDraft(1)
  }

  it.each([['with room on the disk', Infinity], ['on a full disk', 1000]])('is sealed when encryption is switched on (%s)', async (_n, free) => {
    leavePart('conversation')
    encrypt = true
    disk.free = free
    drafts.sealDrafts()
    disk.free = Infinity
    expect(files()).toHaveLength(1)
    expect(readFileSync(join(dir, 'drafts', files()[0])).includes('piece-')).toBe(false)
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    expect(store.getRecordingAudio(store.getRecordings()[0].id)).toHaveLength(1200)
  })

  it('goes away when "Save recordings" is switched off, unless it is a conversation', () => {
    leavePart('dictation')
    drafts.dropDictationDrafts()
    expect(files()).toEqual([])
    leavePart('conversation')
    drafts.dropDictationDrafts()
    expect(files()).toHaveLength(1)
  })
})

describe('a safety copy with an impossible date', () => {
  it.each([1e300, -5])('%s: the audio is kept under the time of the file', async (startedAt) => {
    drafts.startDraft(1, 'dictation', 'openai')
    drafts.appendDraft(1, piece(0))
    drafts.dropDraft(1)
    writeFileSync(join(dir, 'drafts', 'x.part'), Buffer.concat([Buffer.from(JSON.stringify({ id: 'x', kind: 'dictation', provider: 'openai', startedAt, sealed: false }) + '\n'), Buffer.from([0, 0, 7, 208]), Buffer.alloc(2000, 1)]))
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    const [entry] = store.getRecordings()
    expect(Math.abs(entry.timestamp - Date.now())).toBeLessThan(60_000)
    expect(entry.filename).not.toContain('NaN')
  })
})

describe('a damaged encrypted safety copy', () => {
  const spoil = (change: (file: Buffer, frames: number) => Buffer): void => {
    const path = join(dir, 'drafts', files()[0])
    const file = readFileSync(path)
    writeFileSync(path, change(file, file.indexOf(10) + 1))
  }
  beforeEach(async () => {
    encrypt = true
    drafts.startDraft(1, 'dictation', 'openai')
    for (let n = 0; n < 3; n++) drafts.appendDraft(1, piece(n))
    await boot()
  })

  it.each<[string, (file: Buffer, at: number) => Buffer]>([
    ['a flipped byte in the first piece', (f, at) => { f[at + 60] ^= 1; return f }],
    ['only zeros', (f, at) => f.fill(0, at)],
    ['an empty first piece', (f, at) => { f.writeUInt32BE(0, at); return f }]
  ])('with %s is deleted, not kept forever', async (_n, change) => {
    spoil(change)
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toEqual([])
  })

  it('gives back the good part before the damage', async () => {
    spoil((f) => { f[f.length - 5] ^= 1; return f })
    expect(await drafts.recoverLeftoverDrafts()).toBe(1)
    expect(store.getRecordingAudio(store.getRecordings()[0].id)).toEqual(Buffer.concat([0, 1].map(piece)))
  })

  it('is deleted when its key no longer exists', async () => {
    rmSync(join(dir, readdirSync(dir).find((f) => /key/i.test(f))!))
    await boot()
    expect(await drafts.recoverLeftoverDrafts()).toBe(0)
    expect(files()).toEqual([])
  })
})

describe('window titles', () => {
  it('stored by an older version are removed, and nothing else changes', async () => {
    const e = await store.saveRecording(piece(0), { duration: 1, provider: 'openai', recordedProcessName: 'Mail', transcription: 'hello' })
    await store.updateRecording(e.id, { recordedWindowTitle: 'Private subject' })
    const before = store.getRecording(e.id)!
    expect(await store.forgetWindowTitles()).toBe(1)
    expect(readFileSync(join(dir, 'recordings', 'index.json'), 'utf8')).not.toContain('Private subject')
    const { recordedWindowTitle: _gone, ...rest } = before
    expect(store.getRecording(e.id)).toEqual(rest)
    expect(await store.forgetWindowTitles()).toBe(0)
  })
})

describe('window titles in the backups of the index', () => {
  const NAMES = ['index.filtered-1700000000000.json', 'index.corrupt-1700000000000.json', 'index.json.corrupt-1700000000000']
  const text = JSON.stringify({ recordings: [{ id: 'x', transcription: 'keep me', recordedWindowTitle: 'Private "subject"', status: 'completed' }] })

  it.each([['whole', text], ['cut off in the title', text.slice(0, text.indexOf('subject') + 3)]])('are removed too, and the rest stays (%s)', async (_n, content) => {
    const recordings = store.getRecordingsDir()
    for (const n of NAMES) writeFileSync(join(recordings, n), content)
    expect(await store.forgetWindowTitles()).toBe(3)
    for (const n of NAMES) {
      const left = readFileSync(join(recordings, n), 'utf8')
      expect(left).not.toContain('Private')
      expect(left).toContain('keep me')
    }
    expect(readdirSync(recordings).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expect(await store.forgetWindowTitles()).toBe(0)
  })

  it('go with what a crash left of an index write: a copy of the history that nothing reads', async () => {
    const recordings = store.getRecordingsDir()
    writeFileSync(join(recordings, 'index.json.123.1700000000000.tmp'), text)
    writeFileSync(join(recordings, 'other.tmp'), 'not ours')
    expect(await store.forgetWindowTitles()).toBe(1)
    expect(readdirSync(recordings).filter((f) => f.endsWith('.tmp'))).toEqual(['other.tmp'])
  })

  it('are taken out byte for byte: a damaged backup need not be valid text', async () => {
    const path = join(store.getRecordingsDir(), NAMES[0])
    const parts = (title: string): Buffer => Buffer.concat([Buffer.from('{"a":"za\u017c\u00f3\u0142\u0107'), Buffer.from([0xff, 0xc3, 0x28]), Buffer.from(`","recordedWindowTitle" : "${title}","b":1`)])
    writeFileSync(path, parts('Private'))
    await store.forgetWindowTitles()
    expect(readFileSync(path)).toEqual(parts(''))
  })

  it('are removed from sealed backups, which stay sealed and readable', async () => {
    const recordings = store.getRecordingsDir()
    writeFileSync(join(recordings, NAMES[0]), text)
    encrypt = true
    await store.setHistoryEncryption(true)
    const sealed = readdirSync(recordings).find((f) => f.includes('.sealed'))!
    const before = readFileSync(join(recordings, sealed), 'utf8')
    expect(await store.forgetWindowTitles()).toBe(1)
    const after = readFileSync(join(recordings, sealed), 'utf8')
    expect(after).not.toBe(before)
    expect(after).not.toContain('keep me')
    expect(await store.forgetWindowTitles()).toBe(0) // opened again: it is readable and has no title
  })
})

describe('entries left "pending" by the last run', () => {
  it('become failed, so they can be transcribed again; others stay as they are', async () => {
    const stuck = await store.saveRecording(piece(0), { duration: 1, provider: 'openai' })
    const done = await store.saveRecording(piece(1), { duration: 1, provider: 'openai', status: 'completed', transcription: 'hi' })
    await boot()
    expect(await store.failInterruptedRecordings('interrupted')).toBe(1)
    expect(store.getRecording(stuck.id)).toMatchObject({ status: 'failed', error: 'interrupted' })
    expect(store.getRecording(done.id)).toMatchObject({ status: 'completed', transcription: 'hi' })
    expect(await store.failInterruptedRecordings('interrupted')).toBe(0)
  })
})
