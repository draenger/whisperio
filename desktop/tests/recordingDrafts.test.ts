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
const disk = vi.hoisted(() => ({ free: Infinity }))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const full = (): never => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) }
  return {
    ...fs,
    writeSync: (fd: number, data: string | Buffer, ...rest: number[]) => {
      if ((disk.free -= data.length) < 0) full()
      return (fs.writeSync as (...a: unknown[]) => number)(fd, data, ...rest)
    },
    writeFileSync: (path: string, data: string | Buffer, options?: object) => {
      if ((disk.free -= data.length) < 0) {
        fs.writeFileSync(path, '', options) // the name is created, the content does not fit
        full()
      }
      fs.writeFileSync(path, data, options)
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
    drafts.sealOpenDrafts()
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
