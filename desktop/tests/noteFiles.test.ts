import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ notes: [] as Record<string, unknown>[], ask: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'docs' }, dialog: { showSaveDialog: h.ask }, BrowserWindow: class {} }))
vi.mock('../src/main/recordingStore', () => ({
  getRecordings: () => h.notes,
  getDigests: () => ({ '2027-01-02': { text: 'A short day.' } }),
  getRecording: (id: string) => h.notes.find((r) => r.id === id) ?? null
}))
import { noteText, saveNotes } from '../src/main/noteFiles'

const at = (day: number, hour: number): number => new Date(2027, 0, day, hour, 5).getTime()
const note = (id: string, timestamp: number, over = {}): Record<string, unknown> =>
  ({ id, timestamp, duration: 75, status: 'completed', provider: 'openai', transcription: ` text ${id} `, ...over })
const dir = mkdtempSync(join(tmpdir(), 'whisperio-notes-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  h.notes = [note('b', at(2, 14)), note('a', at(2, 9)), note('other', at(3, 9)), note('bad', at(2, 10), { status: 'failed', transcription: undefined })]
  h.ask.mockReset()
})

describe('noteText', () => {
  it('writes one note with its result of AI cleanup', () => {
    expect(noteText([note('a', at(2, 9), { cleanedText: 'Tidy.', cleanedWith: 'Email' }) as never], true)).toBe(
      '# 2027-01-02 09:05\n1 min 15 s, OpenAI\n\ntext a\n\n## Cleaned up (Email)\n\nTidy.\n')
  })
  it('writes a day from the morning on, and plain text without marks', () => {
    const day = h.notes.slice(0, 2) as never
    expect(noteText(day, true)).toBe('# 2027-01-02\n\n## 09:05\n1 min 15 s, OpenAI\n\ntext a\n\n## 14:05\n1 min 15 s, OpenAI\n\ntext b\n')
    expect(noteText(day, false)).not.toContain('#')
  })
  it('leaves out what has no name for people', () => {
    expect(noteText([note('a', at(2, 9), { provider: 'conversation', duration: 4.4 }) as never], false)).toContain('\n4 s\n')
  })
})

describe('saveNotes', () => {
  it('saves one note where the user says', async () => {
    const filePath = join(dir, 'one.txt')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    expect(await saveNotes({ id: 'a' }, null)).toBe('saved')
    expect(readFileSync(filePath, 'utf8')).toBe('2027-01-02 09:05\n1 min 15 s, OpenAI\n\ntext a\n')
    expect(h.ask.mock.calls[0][0].defaultPath).toBe(join('docs', 'Whisperio 2027-01-02 09-05.md'))
  })
  it('saves a day, without the recordings that have no text', async () => {
    const filePath = join(dir, 'day.md')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    expect(await saveNotes({ day: '2027-01-02' }, null)).toBe('saved')
    const text = readFileSync(filePath, 'utf8')
    expect(text.match(/^## /gm)).toHaveLength(3)
    expect(text).toContain('# 2027-01-02\n\n## Summary by AI\n\nA short day.\n\n## 09:05\n')
    expect(text).not.toContain('text other')
  })
  it('writes nothing when the user cancels, and does not ask when there is no text', async () => {
    h.ask.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await saveNotes({ id: 'a' }, null)).toBe('cancelled')
    h.ask.mockClear()
    for (const scope of [{ id: 'bad' }, { id: 'gone' }, { day: '2020-01-01' }, null, { id: 5 }]) expect(await saveNotes(scope, null)).toBe('empty')
    expect(h.ask).not.toHaveBeenCalled()
  })
  it('says when the file could not be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.ask.mockResolvedValue({ canceled: false, filePath: join(dir, 'no', 'such', 'folder.md') })
    expect(await saveNotes({ id: 'a' }, null)).toBe('failed')
  })
})
