import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import { mkdirSync, rmSync, existsSync, readFileSync, unlinkSync, writeFileSync, readdirSync, renameSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'

const testDir = join(tmpdir(), `whisperio-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => testDir)
  }
}))

// Vitest/Vite's ESM interop makes the real `fs` module's namespace object
// non-configurable, so `vi.spyOn(fs, 'unlinkSync')` throws "Cannot redefine
// property" (see https://vitest.dev/guide/browser/#limitations). Re-export
// `unlinkSync` as a real vi.fn() wrapping the actual implementation so the
// locked-file regression tests below can override it with
// `mockImplementationOnce` while every other call still hits the real fs.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    unlinkSync: vi.fn(actual.unlinkSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    readFileSync: vi.fn(actual.readFileSync),
    renameSync: vi.fn(actual.renameSync),
    copyFileSync: vi.fn(actual.copyFileSync)
  }
})

import { audioStillThere,
  getRecordingsDir,
  saveRecording,
  updateRecording,
  getRecordings,
  getRecording,
  deleteRecording,
  forgetDeletedTexts,
  fillCategories,
  noteAudioWentTo,
  saveTextOnly,
  deleteAudio,
  editText,
  deleteOlderThan,
  clearCategory,
  sweepShreddedOrphans,
  deleteAllRecordings,
  deleteRecordingsByDate,
  getRecordingAudio,
  getDigests,
  saveDigest,
  deleteDigest,
  loadIndex,
  saveIndex,
  IndexUnavailableError,
  setSleepSyncForTests,
  setMaxDiskBytes,
  setSpaceNoticeListener,
  tellAboutSpace,
  roomMadeFrom,
  getMaxDiskBytes
} from '../src/main/recordingStore'

const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

describe('recordingStore', () => {
  beforeEach(() => {
    // Ensure test directory exists and is clean
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true })
    }
    mkdirSync(testDir, { recursive: true })
  })

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true })
    }
  })

  describe('summaries of days', () => {
    const digest = (from: string[]): { text: string; at: number; by: string; from: string[] } => ({ text: 'A day.', at: 1, by: 'OpenAI', from })
    const two = async (): Promise<[string, string]> => {
      const a = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const b = await saveRecording(Buffer.from('b'), { duration: 1, provider: 'openai' })
      return [a.id, b.id]
    }

    it('stays while its recordings are there, through other changes', async () => {
      const [a, b] = await two()
      expect(await saveDigest('2027-01-02', digest([a]))).toBe(true)
      await updateRecording(a, { transcription: 'x' })
      await deleteRecording(b)
      expect(getDigests()['2027-01-02'].text).toBe('A day.')
      await deleteDigest('2027-01-02')
      expect(getDigests()).toEqual({})
    })

    it.each(['one', 'the day', 'all'])('goes with a recording it was made from (delete %s)', async (what) => {
      const [a, b] = await two()
      await saveDigest('2027-01-02', digest([a, b]))
      const d = new Date()
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      if (what === 'one') await deleteRecording(a)
      else if (what === 'the day') await deleteRecordingsByDate(today)
      else await deleteAllRecordings()
      expect(getDigests()).toEqual({})
      expect(readFileSync(join(getRecordingsDir(), 'index.json'), 'utf-8')).not.toContain('A day.')
    })

    it('deleting another day leaves it alone, and one from a deleted recording is not stored', async () => {
      const [a, b] = await two()
      await saveDigest('2027-01-02', digest([a]))
      await deleteRecordingsByDate('2001-01-01')
      expect(Object.keys(getDigests())).toEqual(['2027-01-02'])
      await deleteRecording(b)
      expect(await saveDigest('2027-01-03', digest([b]))).toBe(false)
      expect(Object.keys(getDigests())).toEqual(['2027-01-02'])
    })
  })

  it('fills in categories only where there is none, and takes one away everywhere', async () => {
    const ids: string[] = []
    for (const x of ['a', 'b', 'c']) ids.push((await saveRecording(Buffer.from(x), { duration: 1, provider: 'openai' })).id)
    await updateRecording(ids[0], { category: 'work' })
    await deleteRecording(ids[2])
    expect(await fillCategories(new Map(ids.map((id) => [id, 'ideas'])))).toBe(1)
    expect([getRecording(ids[0])!.category, getRecording(ids[1])!.category]).toEqual(['work', 'ideas'])
    await clearCategory('ideas')
    expect('category' in getRecording(ids[1])!).toBe(false)
    expect(getRecording(ids[0])!.category).toBe('work')
  })

  it('keeps who got the audio, and claims nothing about a recording with an unknown past', async () => {
    const fresh = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai', audioWentTo: [] })
    for (const place of ['device', 'groq', 'groq']) await noteAudioWentTo(fresh.id, place)
    expect(getRecording(fresh.id)!.audioWentTo).toEqual(['device', 'groq'])
    const old = await saveRecording(Buffer.from('b'), { duration: 1, provider: 'openai' })
    await noteAudioWentTo(old.id, 'device')
    expect('audioWentTo' in getRecording(old.id)!).toBe(false)
    await noteAudioWentTo(old.id, 'groq')
    expect(getRecording(old.id)!.audioWentTo).toEqual(['groq'])
    await expect(noteAudioWentTo('gone', 'groq')).resolves.toBeUndefined()
  })

  it('does not say "stayed here" after an older version worked on the recording', async () => {
    const [here, sent] = [await saveRecording(Buffer.from('a'), { duration: 1, provider: 'parakeet', audioWentTo: [] }), await saveRecording(Buffer.from('b'), { duration: 1, provider: 'groq', audioWentTo: [] })]
    await noteAudioWentTo(here.id, 'device')
    await noteAudioWentTo(sent.id, 'groq')
    await updateRecording(here.id, { transcription: 'x' })
    expect(getRecording(here.id)!.audioWentTo).toEqual(['device'])
    // Version 1.6 writes the text and the time, and keeps the keys it does not know.
    const path = join(getRecordingsDir(), 'index.json')
    const index = JSON.parse(readFileSync(path, 'utf-8'))
    for (const r of index.recordings) r.updatedAt += 1000
    writeFileSync(path, JSON.stringify(index))
    expect('audioWentTo' in getRecording(here.id)!).toBe(false)
    expect(getRecording(sent.id)!.audioWentTo).toEqual(['groq'])
    await updateRecording(here.id, { transcription: 'y' })
    expect('audioWentTo' in getRecording(here.id)!).toBe(false)
  })

  it('remembers who got the audio also when it could not be written down', async () => {
    const r = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'parakeet', audioWentTo: [] })
    await noteAudioWentTo(r.id, 'device')
    const path = join(getRecordingsDir(), 'index.json')
    const text = readFileSync(path, 'utf-8')
    rmSync(path)
    mkdirSync(path) // cannot be read or written
    setSleepSyncForTests(() => {})
    await noteAudioWentTo(r.id, 'groq')
    setSleepSyncForTests()
    rmSync(path, { recursive: true })
    writeFileSync(path, text)
    expect(getRecording(r.id)!.audioWentTo).toEqual(['device', 'groq'])
    await updateRecording(r.id, { transcription: 'x' })
    expect(readFileSync(path, 'utf-8')).toContain('"groq"')
  })

  describe('text without audio, and old recordings', () => {
    const DAY = 86_400_000
    const made = async (days: number, over: object = { status: 'completed', transcription: 'text' }): Promise<string> => {
      const { id } = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      await updateRecording(id, { timestamp: Date.now() - days * DAY, ...over })
      return id
    }

    it('keeps a text without any file, and it can be deleted like the others', async () => {
      const before = readdirSync(getRecordingsDir()).length
      const r = await saveTextOnly({ text: 'hello', duration: 3, provider: 'groq', audioWentTo: ['groq'] })
      expect(readdirSync(getRecordingsDir()).filter((f) => f !== 'index.json')).toHaveLength(before)
      expect(getRecording(r.id)).toMatchObject({ transcription: 'hello', status: 'completed', size: 0 })
      expect(getRecordingAudio(r.id)).toBeNull()
      expect(await deleteRecording(r.id)).toBe(true)
      expect(getRecordings()).toEqual([])
    })

    it('deletes the audio and keeps the text, but never audio that has none', async () => {
      const id = await made(0)
      const file = getRecording(id)!.filepath
      expect(await deleteAudio(id)).toBe(true)
      expect(existsSync(file)).toBe(false)
      expect(getRecording(id)).toMatchObject({ transcription: 'text', filename: '', size: 0 })
      const failed = await made(0, { status: 'failed', error: 'x' })
      expect(await deleteAudio(failed)).toBe(false)
      expect(getRecordingAudio(failed)).not.toBeNull()
    })

    it('by age, only the audio: new ones, failed ones and the texts stay', async () => {
      const [old, failed, fresh] = [await made(8), await made(8, { status: 'failed', error: 'x' }), await made(6)]
      expect(await deleteOlderThan(7, 'audio')).toBe(1)
      expect(getRecordingAudio(old)).toBeNull()
      expect(getRecording(old)!.transcription).toBe('text')
      expect(getRecordingAudio(fresh)).not.toBeNull()
      expect(getRecordingAudio(failed)).not.toBeNull()
      expect(await deleteOlderThan(7, 'audio')).toBe(0)
    })

    it('by age, everything: nothing of it stays on the disk, and one in progress is left alone', async () => {
      const old = await made(31, { status: 'completed', transcription: 'SECRET' })
      const file = getRecording(old)!.filepath
      const pending = await made(31, { status: 'pending' })
      const fresh = await made(29)
      const backup = join(getRecordingsDir(), 'index.filtered-1.json')
      writeFileSync(backup, JSON.stringify(loadIndex()))
      expect(readFileSync(backup, 'utf-8')).toContain('SECRET')
      expect(await deleteOlderThan(30, 'all')).toBe(1)
      expect(readFileSync(backup, 'utf-8')).not.toContain('SECRET')
      expect(getRecordings().map((r) => r.id).sort()).toEqual([pending, fresh].sort())
      expect(existsSync(file)).toBe(false)
      expect(readFileSync(join(getRecordingsDir(), 'index.json'), 'utf-8')).not.toContain('SECRET')
    })

    it('a wrong clock in the past does not make a new recording old, and a missing date is not an old one', async () => {
      const noDate = await made(0)
      await updateRecording(noDate, { timestamp: null as never })
      await made(6)
      const wrongClock = await made(4000)
      expect(await deleteOlderThan(7, 'all')).toBe(0)
      expect(getRecordings().map((r) => r.id)).toEqual(expect.arrayContaining([wrongClock, noDate]))
    })

    it('a file that cannot be deleted now keeps its entry, and the next time it goes', async () => {
      const id = await made(31)
      vi.mocked(unlinkSync).mockImplementationOnce(() => { throw new Error('EBUSY') })
      expect(await deleteOlderThan(30, 'all')).toBe(0)
      expect(getRecording(id)).toMatchObject({ transcription: 'text' })
      expect(getRecordingAudio(id)).not.toBeNull()
      expect(await deleteOlderThan(30, 'all')).toBe(1)
    })

    it('making room on the disk does not delete a text that has no audio', async () => {
      const text = await saveTextOnly({ text: 'hello', duration: 3, provider: 'groq', audioWentTo: ['groq'] })
      const before = getMaxDiskBytes()
      setMaxDiskBytes(10)
      const longAgo = vi.spyOn(Date, 'now').mockReturnValue(1)
      for (let i = 0; i < 2; i++) await saveRecording(Buffer.alloc(8), { duration: 1, provider: 'openai', status: 'completed', transcription: 'x' })
      longAgo.mockRestore()
      try {
        for (let i = 0; i < 3; i++) await saveRecording(Buffer.alloc(8), { duration: 1, provider: 'openai' })
        expect(getRecordings().filter((r) => r.audioRemoved)).toHaveLength(2)
      } finally {
        setMaxDiskBytes(before)
      }
      expect(getRecording(text.id)?.transcription).toBe('hello')
    })

    it('never means never', async () => {
      await made(4000)
      for (const days of [0, -1, NaN]) expect(await deleteOlderThan(days, 'all')).toBe(0)
      expect(getRecordings()).toHaveLength(1)
    })
  })

  describe('the text of a deleted recording', () => {
    const SECRET = { transcription: 'SECRET said', cleanedText: 'SECRET tidy', error: 'SECRET', recordedProcessName: 'SECRET.exe', speakerNames: { a: 'SECRET' }, segments: [{ speaker: 'a', start: 0, end: 1, text: 'SECRET' }] }
    const onDisk = (): string => readFileSync(join(getRecordingsDir(), 'index.json'), 'utf-8')

    it('is gone from the disk, and the recording stays deleted', async () => {
      const a = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const b = await saveRecording(Buffer.from('b'), { duration: 1, provider: 'openai' })
      await updateRecording(a.id, SECRET)
      await updateRecording(b.id, { transcription: 'stays' })
      expect(onDisk()).toContain('SECRET')
      expect(await deleteRecording(a.id)).toBe(true)
      expect(onDisk()).not.toContain('SECRET')
      expect(getRecordings().map((r) => r.transcription)).toEqual(['stays'])
      expect(await deleteRecording(a.id)).toBe(false)
    })

    it('left by an earlier version is removed once, and nothing else changes', async () => {
      const a = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const b = await saveRecording(Buffer.from('b'), { duration: 1, provider: 'openai' })
      await updateRecording(b.id, { transcription: 'stays' })
      const index = loadIndex()
      const old = index.recordings.find((r) => r.id === a.id)!
      Object.assign(old, SECRET, { deletedAt: 5, updatedAt: 6, size: 0 })
      saveIndex(index)
      const kept = getRecordings()
      expect(onDisk()).toContain('SECRET')
      expect(await forgetDeletedTexts()).toBe(1)
      expect(onDisk()).not.toContain('SECRET')
      expect(loadIndex().recordings.find((r) => r.id === a.id)).toMatchObject({ deletedAt: 5, updatedAt: 6 })
      expect(getRecordings()).toEqual(kept)
      expect(await forgetDeletedTexts()).toBe(0)
    })
  })

  describe('getRecordingsDir', () => {
    it('creates the recordings directory if it does not exist', () => {
      const dir = getRecordingsDir()
      expect(dir).toBe(join(testDir, 'recordings'))
      expect(existsSync(dir)).toBe(true)
    })
  })

  describe('saveRecording', () => {
    it('three saves in the same second get distinct files with intact audio', async () => {
      const fixed = new Date(2026, 10, 1, 12, 0, 0).getTime()
      const spy = vi.spyOn(Date, 'now').mockReturnValue(fixed)
      try {
        const a = await saveRecording(Buffer.from('first-audio'), { duration: 1, provider: 'openai' })
        const b = await saveRecording(Buffer.from('second-audio'), { duration: 1, provider: 'openai' })
        const c = await saveRecording(Buffer.from('third-audio'), { duration: 1, provider: 'openai' })
        expect([a.filename, b.filename, c.filename]).toEqual([
          'recording-2026-11-01-120000.webm',
          'recording-2026-11-01-120000-2.webm',
          'recording-2026-11-01-120000-3.webm'
        ])
        expect(readFileSync(a.filepath, 'utf-8')).toBe('first-audio')
        expect(readFileSync(b.filepath, 'utf-8')).toBe('second-audio')
        expect(readFileSync(c.filepath, 'utf-8')).toBe('third-audio')
        await deleteRecording(a.id)
        expect(existsSync(b.filepath)).toBe(true)
        expect(existsSync(c.filepath)).toBe(true)
      } finally {
        spy.mockRestore()
      }
    })

    it('rejects a non-EEXIST audio write error without adding an index entry', async () => {
      const error = new Error('EACCES: permission denied') as NodeJS.ErrnoException
      error.code = 'EACCES'
      vi.mocked(writeFileSync).mockImplementationOnce((() => { throw error }) as never)

      await expect(saveRecording(Buffer.from('audio'), { duration: 1, provider: 'openai' })).rejects.toBe(error)
      expect(loadIndex().recordings).toHaveLength(0)
      expect(readdirSync(getRecordingsDir()).filter((name) => name.endsWith('.webm'))).toHaveLength(0)
    })

    it('rejects after exhausting exclusive-create collisions', async () => {
      const actual = await vi.importActual<typeof import('fs')>('fs')
      const write = vi.mocked(writeFileSync)
      const before = write.mock.calls.length
      const error = new Error('EEXIST: file already exists') as NodeJS.ErrnoException
      error.code = 'EEXIST'
      write.mockImplementation(((path: string, data: unknown, options: unknown) => {
        if (typeof options === 'object' && options !== null && 'flag' in options && options.flag === 'wx') {
          throw error
        }
        return (actual.writeFileSync as (...args: unknown[]) => void)(path, data, options)
      }) as never)
      try {
        await expect(saveRecording(Buffer.from('audio'), { duration: 1, provider: 'openai' })).rejects.toBe(error)
      } finally {
        write.mockImplementation(actual.writeFileSync as never)
      }
      expect(write.mock.calls.slice(before).filter(([, , options]) =>
        typeof options === 'object' && options !== null && 'flag' in options && options.flag === 'wx'
      )).toHaveLength(1000) // base name + suffixes -2..-1000
      expect(loadIndex().recordings).toHaveLength(0)
      expect(readdirSync(getRecordingsDir()).filter((name) => name.endsWith('.webm'))).toHaveLength(0)
    })

    it('creates file on disk and adds to index', async () => {
      const audio = Buffer.from('fake-audio-data')
      const entry = await saveRecording(audio, { duration: 5, provider: 'openai' })

      expect(entry.id).toMatch(/^rec-\d+-[a-z0-9]{4}$/)
      expect(entry.filename).toMatch(/^recording-\d{4}-\d{2}-\d{2}-\d{6}\.webm$/)
      expect(entry.status).toBe('pending')
      expect(entry.provider).toBe('openai')
      expect(entry.duration).toBe(5)
      expect(entry.size).toBe(audio.length)
      expect(existsSync(entry.filepath)).toBe(true)

      const savedAudio = readFileSync(entry.filepath)
      expect(savedAudio.toString()).toBe('fake-audio-data')

      const index = loadIndex()
      expect(index.recordings).toHaveLength(1)
      expect(index.recordings[0].id).toBe(entry.id)
    })

    // Context-aware tone (v1.5 Work Item B): the context snapshot captured at
    // recording time (main/index.ts's `recordings:save` handler) is persisted
    // onto the entry, additively — see recordingStore.ts's RecordingEntry doc
    // comment for why this must survive to a later on-demand "Clean up" click.
    it('persists a context snapshot (recordedProcessName/recordedWindowTitle) when provided', async () => {
      const entry = await saveRecording(Buffer.from('audio'), {
        duration: 5,
        provider: 'openai',
        recordedProcessName: 'Slack',
        recordedWindowTitle: '#general'
      })

      expect(entry.recordedProcessName).toBe('Slack')
      expect(entry.recordedWindowTitle).toBe('#general')

      const index = loadIndex()
      expect(index.recordings[0].recordedProcessName).toBe('Slack')
      expect(index.recordings[0].recordedWindowTitle).toBe('#general')
    })

    it('omits the context snapshot fields entirely when not provided (additive, no context-aware-tone-off noise)', async () => {
      await saveRecording(Buffer.from('audio'), { duration: 5, provider: 'openai' })

      const raw = JSON.parse(readFileSync(join(getRecordingsDir(), 'index.json'), 'utf-8'))
      expect('recordedProcessName' in raw.recordings[0]).toBe(false)
      expect('recordedWindowTitle' in raw.recordings[0]).toBe(false)
    })
  })

  describe('getRecordings', () => {
    it('returns sorted list by timestamp descending', async () => {
      // Pin Date.now so the three recordings get distinct, increasing timestamps —
      // otherwise same-millisecond saves collide and the sort order is undefined (flaky).
      const nowSpy = vi.spyOn(Date, 'now')
      nowSpy.mockReturnValue(1_000)
      const entry1 = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      nowSpy.mockReturnValue(2_000)
      const entry2 = await saveRecording(Buffer.from('b'), { duration: 2, provider: 'elevenlabs' })
      nowSpy.mockReturnValue(3_000)
      const entry3 = await saveRecording(Buffer.from('c'), { duration: 3, provider: 'openai' })
      nowSpy.mockRestore()

      const list = getRecordings()
      expect(list).toHaveLength(3)
      // Most recent first
      expect(list[0].id).toBe(entry3.id)
      expect(list[1].id).toBe(entry2.id)
      expect(list[2].id).toBe(entry1.id)
    })

    it('returns empty array when no recordings exist', () => {
      expect(getRecordings()).toEqual([])
    })
  })

  describe('getRecording', () => {
    it('returns a single recording by id', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 10, provider: 'openai' })
      const found = getRecording(entry.id)
      expect(found).not.toBeNull()
      expect(found!.id).toBe(entry.id)
    })

    it('returns null for nonexistent id', () => {
      expect(getRecording('rec-nonexistent-0000')).toBeNull()
    })
  })

  describe('updateRecording', () => {
    it('merges updates into existing entry', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })

      const updated = await updateRecording(entry.id, {
        status: 'completed',
        transcription: 'Hello world'
      })

      expect(updated).not.toBeNull()
      expect(updated!.status).toBe('completed')
      expect(updated!.transcription).toBe('Hello world')
      expect(updated!.provider).toBe('openai')
      expect(updated!.duration).toBe(5)

      // Verify persisted
      const persisted = getRecording(entry.id)
      expect(persisted!.status).toBe('completed')
      expect(persisted!.transcription).toBe('Hello world')
    })

    it('returns null for nonexistent id', async () => {
      expect(await updateRecording('rec-nonexistent-0000', { status: 'failed' })).toBeNull()
    })
  })

  describe('deleteRecording', () => {
    it('removes file and index entry', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      expect(existsSync(entry.filepath)).toBe(true)

      const result = await deleteRecording(entry.id)
      expect(result).toBe(true)
      expect(existsSync(entry.filepath)).toBe(false)
      expect(getRecording(entry.id)).toBeNull()
      expect(getRecordings()).toHaveLength(0)
    })

    it('returns false for nonexistent id', async () => {
      expect(await deleteRecording('rec-nonexistent-0000')).toBe(false)
    })

    it('leaves a tombstone in the index but hides it from reads (LWW convergence)', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      expect(entry.updatedAt).toBeGreaterThan(0)

      await deleteRecording(entry.id)

      // Hidden from every reader, exactly as a hard delete used to be.
      expect(getRecording(entry.id)).toBeNull()
      expect(getRecordings()).toHaveLength(0)
      expect(getRecordingAudio(entry.id)).toBeNull()
      expect(existsSync(entry.filepath)).toBe(false)

      // But a soft-delete tombstone survives in the raw index so the removal can
      // converge across devices instead of being silently resurrected by a stale add.
      const raw = loadIndex()
      expect(raw.recordings).toHaveLength(1)
      expect(raw.recordings[0].id).toBe(entry.id)
      expect(raw.recordings[0].deletedAt).toBeGreaterThan(0)
      expect(raw.recordings[0].updatedAt).toBeGreaterThanOrEqual(entry.updatedAt!)
      // Freed bytes no longer count against the disk quota.
      expect(raw.recordings[0].size).toBe(0)
    })

    it('cannot be updated once tombstoned', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      await deleteRecording(entry.id)
      expect(await updateRecording(entry.id, { status: 'completed' })).toBeNull()
    })

    /** A backup the way the app writes it: the whole history, indented, with a summary. */
    const backupText = (): string => JSON.stringify({ ...loadIndex(), digests: { day: { text: 'SUMMARY', at: 1, by: 'x', from: [] } } }, null, 2)
    const two = async (): Promise<[string, string]> => {
      const made = [] as string[]
      for (const text of ['GONE "x" } ] ą', 'KEPT { [ ż']) {
        const r = await saveRecording(Buffer.from(text), { duration: 1, provider: 'openai', status: 'completed', transcription: text, segments: [{ speaker: 'a', start: 0, end: 1, text }] })
        made.push(r.id)
      }
      return made as [string, string]
    }

    it.each([['one', (id: string) => deleteRecording(id)], ['a day', () => deleteRecordingsByDate(today())]])('deleting %s deletes its text in the backups of the history too', async (what, remove) => {
      const [gone] = await two()
      const files = {
        'index.filtered-1.json': backupText(),
        'index.corrupt-2.json': backupText().replace('"recordings": [', '"recordings": [,'),
        'index.json.corrupt-3': backupText().slice(0, backupText().indexOf('KEPT') + 4), // cut off
        'index.corrupt-4.json': backupText().replace('"duration": 1', '"duration": "1') // a quote too many
      }
      for (const [name, text] of Object.entries(files)) writeFileSync(join(getRecordingsDir(), name), text)
      await remove(gone)
      for (const name of Object.keys(files)) {
        const left = readFileSync(join(getRecordingsDir(), name), 'utf-8')
        expect(left, name).not.toContain('GONE')
        expect(left, name).not.toContain('SUMMARY')
        if (what === 'one') expect(left, name).toContain('KEPT')
      }
      if (what === 'one') expect(JSON.parse(readFileSync(join(getRecordingsDir(), 'index.filtered-1.json'), 'utf-8')).recordings).toMatchObject([{ id: gone }, { transcription: 'KEPT { [ ż' }])
    })

    it('cleans the backups left by earlier versions once, and only of what was deleted', async () => {
      const [gone] = await two()
      const index = loadIndex()
      Object.assign(index.recordings[0], { deletedAt: 5 }) // as 1.6 left it, text and all
      saveIndex(index)
      const path = join(getRecordingsDir(), 'index.filtered-1.json')
      writeFileSync(path, backupText().replace(/"deletedAt": 5/, '"x": 0'))
      expect(await forgetDeletedTexts()).toBe(2)
      expect(readFileSync(path, 'utf-8')).not.toContain('GONE')
      expect(readFileSync(path, 'utf-8')).toContain('KEPT')
      expect(JSON.stringify(loadIndex())).not.toContain('GONE')
      expect(await forgetDeletedTexts()).toBe(0)
      expect(loadIndex().recordings[0].id).toBe(gone)
    })

    it('deletes audio that another program held open at the next start', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      vi.mocked(unlinkSync).mockImplementationOnce(() => { throw new Error('EBUSY') })
      await deleteRecording(entry.id)
      expect(existsSync(entry.filepath)).toBe(true)
      expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
      expect(existsSync(entry.filepath)).toBe(false)
    })

    // Regression: unlinkSync used to be bare (no try/catch) in this path, unlike
    // evictToQuota's best-effort pattern. A locked file (AV/backup holding a handle,
    // or a TOCTOU gap after existsSync) throws EBUSY/EPERM, which used to reject the
    // whole enqueue()'d mutation before saveIndex ran — the recording would reappear
    // as if delete never happened. It must still converge (tombstone written).
    it('counts the audio that another program holds', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      const real = vi.mocked(unlinkSync).getMockImplementation()
      vi.mocked(unlinkSync).mockImplementation(() => { throw new Error('EBUSY') })
      try {
        await deleteRecording(entry.id)
        expect(audioStillThere()).toBe(1)
      } finally {
        vi.mocked(unlinkSync).mockImplementation(real!)
      }
      unlinkSync(entry.filepath)
      expect(audioStillThere()).toBe(0)
    })

    it('still tombstones the entry when unlinkSync throws (locked file)', async () => {
      const entry = await saveRecording(Buffer.from('data'), { duration: 5, provider: 'openai' })
      const unlinkSpy = vi.mocked(unlinkSync).mockImplementationOnce(() => {
        throw new Error('EBUSY: resource busy or locked')
      })

      const result = await deleteRecording(entry.id)

      expect(result).toBe(true)
      expect(getRecording(entry.id)).toBeNull()
      const raw = loadIndex()
      expect(raw.recordings).toHaveLength(1)
      expect(raw.recordings[0].deletedAt).toBeGreaterThan(0)
    })
  })

  describe('deleteAllRecordings', () => {
    it('clears everything', async () => {
      const entry1 = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const entry2 = await saveRecording(Buffer.from('b'), { duration: 2, provider: 'openai' })

      await deleteAllRecordings()

      expect(existsSync(entry1.filepath)).toBe(false)
      expect(existsSync(entry2.filepath)).toBe(false)
      expect(getRecordings()).toHaveLength(0)
    })

    // Regression: a locked file must not abort the index clear for the rest of
    // the batch (see deleteRecording's locked-file regression test above).
    it('still clears the index even when unlinkSync throws for one file (locked file)', async () => {
      await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      await saveRecording(Buffer.from('b'), { duration: 2, provider: 'openai' })
      const unlinkSpy = vi.mocked(unlinkSync).mockImplementationOnce(() => {
        throw new Error('EBUSY: resource busy or locked')
      })

      await deleteAllRecordings()

      expect(getRecordings()).toHaveLength(0)
      expect(loadIndex().recordings).toHaveLength(0)
    })
  })

  describe('deleteRecordingsByDate', () => {
    it('filters correctly and only deletes recordings from specified date', async () => {
      const entry1 = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })

      // Manually set timestamp to a different date
      const yesterday = new Date('2025-01-15T10:00:00Z').getTime()
      await updateRecording(entry1.id, { timestamp: yesterday })

      const entry2 = await saveRecording(Buffer.from('b'), { duration: 2, provider: 'openai' })

      await deleteRecordingsByDate('2025-01-15')

      const remaining = getRecordings()
      expect(remaining).toHaveLength(1)
      expect(remaining[0].id).toBe(entry2.id)
    })

    // Regression: a locked file for the matched-date recording must not abort the
    // rewrite of the index (see deleteRecording's locked-file regression test above).
    it('still removes the index entry when unlinkSync throws (locked file)', async () => {
      const entry1 = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const yesterday = new Date('2025-01-15T10:00:00Z').getTime()
      await updateRecording(entry1.id, { timestamp: yesterday })
      const entry2 = await saveRecording(Buffer.from('b'), { duration: 2, provider: 'openai' })

      const unlinkSpy = vi.mocked(unlinkSync).mockImplementationOnce(() => {
        throw new Error('EBUSY: resource busy or locked')
      })

      await deleteRecordingsByDate('2025-01-15')

      const remaining = getRecordings()
      expect(remaining).toHaveLength(1)
      expect(remaining[0].id).toBe(entry2.id)
    })
  })

  describe('getRecordingAudio', () => {
    it('reads file back from disk', async () => {
      const audio = Buffer.from('test-audio-content-12345')
      const entry = await saveRecording(audio, { duration: 3, provider: 'openai' })

      const retrieved = getRecordingAudio(entry.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved!.toString()).toBe('test-audio-content-12345')
    })

    it('returns null for nonexistent id', () => {
      expect(getRecordingAudio('rec-nonexistent-0000')).toBeNull()
    })
  })

  describe('loadIndex / saveIndex', () => {
    it('returns empty recordings when index does not exist', () => {
      const index = loadIndex()
      expect(index).toEqual({ recordings: [] })
    })

    it('round-trips index data', () => {
      const index = {
        recordings: [
          {
            id: 'rec-123-abcd',
            filename: 'test.webm',
            filepath: '/tmp/test.webm',
            timestamp: 1000,
            duration: 5,
            status: 'completed' as const,
            provider: 'openai',
            transcription: 'hello',
            size: 100
          }
        ]
      }

      // Ensure recordings dir exists
      getRecordingsDir()
      saveIndex(index)

      const loaded = loadIndex()
      expect(loaded).toEqual(index)
    })
  })

  describe('disk quota eviction', () => {
    const originalCap = getMaxDiskBytes()

    afterEach(() => {
      setMaxDiskBytes(originalCap)
    })

    const text = { provider: 'openai', transcription: 'hello', status: 'completed' as const }
    const WEEK = 7 * 86_400_000
    /** The user knows about the limit for more than a week. */
    const toldLongAgo = (): void => writeFileSync(join(getRecordingsDir(), 'index.json'), JSON.stringify({ recordings: [], spaceNoticeAt: 1 }))

    it('takes the oldest audio when there is too much of it, and keeps every text', async () => {
      setMaxDiskBytes(30) // room is made down to 90 % of it
      toldLongAgo()
      const nowSpy = vi.spyOn(Date, 'now')
      const made: { id: string; filepath: string }[] = []
      for (const time of [1, 2, 3].map((n) => WEEK + n * 1_000)) {
        nowSpy.mockReturnValue(time)
        made.push(await saveRecording(Buffer.alloc(20), { duration: 1, ...text }))
      }
      nowSpy.mockRestore()

      expect(getRecordings()).toHaveLength(3)
      for (const old of made.slice(0, 2)) {
        expect(getRecording(old.id)).toMatchObject({ transcription: 'hello', duration: 1, filename: '', size: 0, audioRemoved: 'space' })
        expect(existsSync(old.filepath)).toBe(false)
      }
      expect(getRecording(made[2].id)).not.toHaveProperty('audioRemoved')
      expect(existsSync(made[2].filepath)).toBe(true)
    })

    it('the first time it only says so: nothing is deleted for a week, and then it is', async () => {
      const told = vi.fn()
      setSpaceNoticeListener(told)
      setMaxDiskBytes(30)
      vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
      try {
        const old = await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
        await tellAboutSpace()
        expect(told).not.toHaveBeenCalled()
        expect(roomMadeFrom()).toBeNull()
        vi.setSystemTime(Date.now() + 1_000)
        const from = Date.now() + WEEK
        await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
        await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
        await tellAboutSpace()
        expect(told.mock.calls).toEqual([[from]])
        expect(roomMadeFrom()).toBe(from)
        vi.setSystemTime(from - 1)
        await saveRecording(Buffer.alloc(1), { duration: 1, ...text })
        expect(existsSync(old.filepath)).toBe(true)
        vi.setSystemTime(from)
        await saveRecording(Buffer.alloc(1), { duration: 1, ...text })
        expect(existsSync(old.filepath)).toBe(false)
        expect(roomMadeFrom()).toBeNull()
        expect(told).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
        setSpaceNoticeListener(() => {})
      }
    })

    it('says it before the limit is reached, and deletes nothing below the limit', async () => {
      const told = vi.fn()
      setSpaceNoticeListener(told)
      setMaxDiskBytes(100)
      await saveRecording(Buffer.alloc(85), { duration: 1, ...text })
      expect(told).not.toHaveBeenCalled()
      await saveRecording(Buffer.alloc(1), { duration: 1, ...text })
      expect(told).toHaveBeenCalledTimes(1)
      toldLongAgo()
      await saveRecording(Buffer.alloc(95), { duration: 1, ...text })
      await saveRecording(Buffer.alloc(1), { duration: 1, ...text })
      expect(getRecordings().some((r) => r.audioRemoved)).toBe(false)
      setSpaceNoticeListener(() => {})
    })

    it('whoever has too much audio after an update is told at the start', async () => {
      const told = vi.fn()
      const old = await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
      setSpaceNoticeListener(told)
      setMaxDiskBytes(10)
      await tellAboutSpace()
      await tellAboutSpace()
      expect(told).toHaveBeenCalledTimes(1)
      expect(existsSync(old.filepath)).toBe(true)
      setSpaceNoticeListener(() => {})
    })

    it('never takes audio that has no text yet, also when that is more than the limit', async () => {
      setMaxDiskBytes(30)
      toldLongAgo()
      const waiting = [
        await saveRecording(Buffer.alloc(20), { duration: 1, provider: 'openai', status: 'failed', error: 'x' }),
        await saveRecording(Buffer.alloc(20), { duration: 1, provider: 'openai' }),
        await saveRecording(Buffer.alloc(20), { duration: 1, provider: 'openai', status: 'completed', transcription: ' ' })
      ]
      await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
      for (const r of waiting) expect(existsSync(r.filepath)).toBe(true)

      // Once there is a text, the next recording may take the audio.
      await updateRecording(waiting[0].id, { status: 'completed', transcription: 'now there is one' })
      await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
      expect(existsSync(waiting[0].filepath)).toBe(false)
      expect(getRecording(waiting[0].id)?.transcription).toBe('now there is one')
    })

    it('audio that is in use now stays, with its entry', async () => {
      setMaxDiskBytes(30)
      toldLongAgo()
      const old = await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
      vi.mocked(unlinkSync).mockImplementation(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) })
      try {
        await saveRecording(Buffer.alloc(20), { duration: 1, ...text })
      } finally {
        vi.mocked(unlinkSync).mockReset()
        vi.mocked(unlinkSync).mockImplementation((await vi.importActual<typeof import('fs')>('fs')).unlinkSync)
      }
      expect(getRecording(old.id)).toMatchObject({ filepath: old.filepath, size: 20 })
    })

    it('never evicts the recording just saved, even if it alone exceeds the cap', async () => {
      setMaxDiskBytes(10) // cap smaller than a single recording

      const entry = await saveRecording(Buffer.alloc(50), { duration: 1, provider: 'openai' })

      expect(getRecording(entry.id)).not.toBeNull()
      expect(existsSync(entry.filepath)).toBe(true)
    })

    it('keeps all recordings when under the default cap (no eviction)', async () => {
      const a = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const b = await saveRecording(Buffer.from('b'), { duration: 2, provider: 'openai' })

      expect(getRecordings()).toHaveLength(2)
      expect(existsSync(a.filepath)).toBe(true)
      expect(existsSync(b.filepath)).toBe(true)
    })
  })

  describe('ID generation format', () => {
    it('generates IDs matching the expected pattern', async () => {
      const entry = await saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })
      expect(entry.id).toMatch(/^rec-\d+-[a-z0-9]{4}$/)
    })

    it('generates unique IDs', async () => {
      const entry1 = await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
      const entry2 = await saveRecording(Buffer.from('b'), { duration: 1, provider: 'openai' })
      expect(entry1.id).not.toBe(entry2.id)
    })
  })

  describe('corrupt index handling', () => {
    const backups = () => readdirSync(getRecordingsDir()).filter((f) => f.startsWith('index.corrupt-'))
    const indexFile = () => join(getRecordingsDir(), 'index.json')

    it('moves a truncated index aside with original bytes and survives a later save', async () => {
      const original = '{"recordings":[{"id":"rec-1","filename":"a.webm"'
      writeFileSync(indexFile(), original, 'utf-8')
      expect(loadIndex()).toEqual({ recordings: [] })
      expect(backups()).toHaveLength(1)
      expect(readFileSync(join(getRecordingsDir(), backups()[0]), 'utf-8')).toBe(original)

      await saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })
      expect(backups()).toHaveLength(1)
      expect(readFileSync(join(getRecordingsDir(), backups()[0]), 'utf-8')).toBe(original)
      expect(getRecordings()).toHaveLength(1)
    })

    it.each(['{}', '{"recordings":5}', '[]', 'null'])('treats wrong shape %s as corrupt', (raw) => {
      writeFileSync(indexFile(), raw, 'utf-8')
      expect(loadIndex()).toEqual({ recordings: [] })
      expect(backups()).toHaveLength(1)
      expect(readFileSync(join(getRecordingsDir(), backups()[0]), 'utf-8')).toBe(raw)
    })

    it('does not create another backup on repeated loads', () => {
      writeFileSync(indexFile(), '{oops', 'utf-8')
      loadIndex()
      loadIndex()
      expect(backups()).toHaveLength(1)
    })

    it('filters entries without a string id but keeps valid ones, no backup', () => {
      const good = { id: 'rec-1', filename: 'a.webm' }
      writeFileSync(indexFile(), JSON.stringify({ recordings: [good, null, 3, {}, { id: 7 }] }), 'utf-8')
      expect(loadIndex().recordings).toEqual([good])
      expect(backups()).toHaveLength(0)
    })

    it('leaves a valid index unchanged', () => {
      const idx = { recordings: [{ id: 'rec-1' }, { id: 'rec-2' }] }
      writeFileSync(indexFile(), JSON.stringify(idx), 'utf-8')
      expect(loadIndex()).toEqual(idx)
      expect(backups()).toHaveLength(0)
    })

    it('creates no backup when the index is missing', () => {
      expect(loadIndex()).toEqual({ recordings: [] })
      expect(backups()).toHaveLength(0)
    })

    const sleeps: number[] = []
    beforeEach(() => {
      sleeps.length = 0
      setSleepSyncForTests((ms) => { sleeps.push(ms) })
    })
    afterEach(() => setSleepSyncForTests())

    const ebusy = (): never => {
      const e = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException
      e.code = 'EBUSY'
      throw e
    }
    const restoreFs = async (): Promise<void> => {
      const actual = await vi.importActual<typeof import('fs')>('fs')
      vi.mocked(readFileSync).mockImplementation(actual.readFileSync as never)
      vi.mocked(renameSync).mockImplementation(actual.renameSync as never)
      vi.mocked(copyFileSync).mockImplementation(actual.copyFileSync as never)
    }

    it('persistent read lock (EBUSY) throws, never quarantines, and a save cannot overwrite the index', async () => {
      const good = JSON.stringify({ recordings: [{ id: 'rec-1', filename: 'a.webm' }] })
      writeFileSync(indexFile(), good, 'utf-8')
      const actual = await vi.importActual<typeof import('fs')>('fs')
      vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: unknown[]) => {
        if (String(path).endsWith('index.json')) ebusy()
        return (actual.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)
      }) as never)
      try {
        expect(() => loadIndex()).toThrow(IndexUnavailableError)
        await expect(saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })).rejects.toThrow(
          IndexUnavailableError
        )
      } finally {
        await restoreFs()
      }
      expect(backups()).toHaveLength(0)
      expect(readFileSync(indexFile(), 'utf-8')).toBe(good)
    })

    it('a transient read lock is retried and succeeds', () => {
      const idx = { recordings: [{ id: 'rec-1' }] }
      writeFileSync(indexFile(), JSON.stringify(idx), 'utf-8')
      vi.mocked(readFileSync).mockImplementationOnce((() => ebusy()) as never)
      expect(loadIndex()).toEqual(idx)
      expect(backups()).toHaveLength(0)
    })

    it('read retries back off (25,50,100,200) and attempt count is unchanged', () => {
      writeFileSync(indexFile(), JSON.stringify({ recordings: [] }), 'utf-8')
      const m = vi.mocked(readFileSync)
      const before = m.mock.calls.length
      m.mockImplementation((() => ebusy()) as never)
      try {
        expect(() => loadIndex()).toThrow(IndexUnavailableError)
      } finally {
        const calls = m.mock.calls.length - before
        m.mockReset()
        expect(calls).toBe(5)
      }
      expect(sleeps).toEqual([25, 50, 100, 200])
    })

    it('saveRecording with unavailable index writes no audio file', async () => {
      writeFileSync(indexFile(), JSON.stringify({ recordings: [] }), 'utf-8')
      const actual = await vi.importActual<typeof import('fs')>('fs')
      vi.mocked(readFileSync).mockImplementation(((path: string, ...rest: unknown[]) => {
        if (String(path).endsWith('index.json')) ebusy()
        return (actual.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)
      }) as never)
      try {
        await expect(saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })).rejects.toThrow(IndexUnavailableError)
      } finally {
        await restoreFs()
      }
      expect(readdirSync(getRecordingsDir()).filter((f) => f.endsWith('.webm'))).toHaveLength(0)
    })

    it('index write failure removes the just-written audio', async () => {
      const actual = await vi.importActual<typeof import('fs')>('fs')
      vi.mocked(renameSync).mockImplementation(((from: string, to: string) => {
        if (String(to).endsWith('index.json')) {
          const e = new Error('ENOSPC') as NodeJS.ErrnoException
          e.code = 'ENOSPC'
          throw e
        }
        return actual.renameSync(from, to)
      }) as never)
      try {
        await expect(saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })).rejects.toThrow('ENOSPC')
      } finally {
        await restoreFs()
      }
      expect(readdirSync(getRecordingsDir()).filter((f) => f.endsWith('.webm'))).toHaveLength(0)
    })

    it('entries dropped by the id filter are backed up once to index.filtered-<ts>.json', () => {
      const original = JSON.stringify({ recordings: [{ id: 'rec-1' }, { nope: true }, null] })
      writeFileSync(indexFile(), original, 'utf-8')
      expect(loadIndex().recordings).toEqual([{ id: 'rec-1' }])
      expect(loadIndex().recordings).toEqual([{ id: 'rec-1' }])
      const f = readdirSync(getRecordingsDir()).filter((n) => n.startsWith('index.filtered-'))
      expect(f).toHaveLength(1)
      expect(readFileSync(join(getRecordingsDir(), f[0]), 'utf-8')).toBe(original)
    })

    it('corrupt index that can be neither renamed nor copied: throws and a save does not overwrite it', async () => {
      const original = '{broken'
      writeFileSync(indexFile(), original, 'utf-8')
      vi.mocked(renameSync).mockImplementation((() => ebusy()) as never)
      vi.mocked(copyFileSync).mockImplementation((() => ebusy()) as never)
      try {
        expect(() => loadIndex()).toThrow(IndexUnavailableError)
        await expect(saveRecording(Buffer.from('x'), { duration: 1, provider: 'openai' })).rejects.toThrow()
      } finally {
        await restoreFs()
      }
      expect(readFileSync(indexFile(), 'utf-8')).toBe(original)
      expect(backups()).toHaveLength(0)
    })

    it('copy-only backup (rename locked) is made once, not on every read', async () => {
      writeFileSync(indexFile(), '{broken', 'utf-8')
      const actual = await vi.importActual<typeof import('fs')>('fs')
      vi.mocked(renameSync).mockImplementation(((from: string, to: string) => {
        if (String(from).endsWith('index.json')) ebusy()
        return actual.renameSync(from, to)
      }) as never)
      try {
        expect(loadIndex()).toEqual({ recordings: [] })
        expect(loadIndex()).toEqual({ recordings: [] })
        expect(getRecordings()).toEqual([])
      } finally {
        await restoreFs()
      }
      expect(backups()).toHaveLength(1)
      expect(readFileSync(join(getRecordingsDir(), backups()[0]), 'utf-8')).toBe('{broken')
    })
  })
})

describe('the own version of a text', () => {
  const made = (transcription = 'as heard', over: object = {}): Promise<{ id: string }> =>
    saveRecording(Buffer.from('audio'), { duration: 1, provider: 'openai', transcription, status: 'completed', ...over })

  beforeEach(() => {
    rmSync(testDir, { recursive: true, force: true })
    mkdirSync(testDir, { recursive: true })
  })

  it('keeps the original through several changes, and going back to it ends the edit', async () => {
    const { id } = await made()
    await editText(id, 'first', 'as heard')
    expect(await editText(id, 'second', 'first')).toMatchObject({ transcription: 'second', originalText: 'as heard', editedAt: expect.any(Number) })
    await editText(id, 'as heard', 'second')
    const back = getRecording(id)!
    expect(back.transcription).toBe('as heard')
    expect('originalText' in back).toBe(false)
  })

  it('changes nothing when the text is another one by now, is empty, belongs to a conversation, or the recording is gone', async () => {
    const { id } = await made()
    expect(await editText(id, 'mine', 'an older text')).toBeNull()
    expect(await editText(id, ' ', 'as heard')).toBeNull()
    expect(getRecording(id)!.transcription).toBe('as heard')
    const talk = await made('Speaker 1: hi', { segments: [{ speaker: 'speaker_0', start: 0, end: 1, text: 'hi' }] })
    expect(await editText(talk.id, 'mine', 'Speaker 1: hi')).toBeNull()
    await deleteRecording(id)
    expect(await editText(id, 'mine', 'as heard')).toBeNull()
  })

  it('one turn of a conversation: the text of the whole follows, the others stay, and the way back is kept', async () => {
    const { id } = await made('Speaker 1: hi\n\nAnna: helo', {
      segments: [{ speaker: 'a', start: 0, end: 1, text: 'hi' }, { speaker: 'b', start: 1, end: 2, text: 'helo' }]
    })
    await updateRecording(id, { speakerNames: { b: 'Anna' } })
    const changed = await editText(id, 'hello', 'helo', 1)
    expect(changed).toMatchObject({ transcription: 'Speaker 1: hi\n\nAnna: hello', editedAt: expect.any(Number) })
    expect(changed!.segments).toEqual([{ speaker: 'a', start: 0, end: 1, text: 'hi' }, { speaker: 'b', start: 1, end: 2, text: 'hello', originalText: 'helo' }])
    expect(await editText(id, 'x', 'helo', 1)).toBeNull()
    for (const turn of [-1, 2, 0.5, NaN]) expect(await editText(id, 'x', 'hi', turn)).toBeNull()
    expect((await editText(id, 'helo', 'hello', 1))!.segments![1]).toEqual({ speaker: 'b', start: 1, end: 2, text: 'helo' })
  })

  it('deleting the recording takes both versions off the disk', async () => {
    const { id } = await made('a secret as heard')
    await editText(id, 'a secret as written', 'a secret as heard')
    await deleteRecording(id)
    expect(readFileSync(join(getRecordingsDir(), 'index.json'), 'utf8')).not.toContain('a secret')
  })
})
