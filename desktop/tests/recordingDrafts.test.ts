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
