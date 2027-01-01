import { mkdirSync, mkdtempSync, readdirSync, lstatSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ notes: [] as Record<string, unknown>[], ask: vi.fn(), warn: vi.fn(), sealed: false, write: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'docs' }, dialog: { showSaveDialog: h.ask, showMessageBox: h.warn }, BrowserWindow: class {} }))
vi.mock('../src/main/recordingStore', () => ({
  historyIsSealed: () => h.sealed,
  getRecordings: () => h.notes,
  getDigests: () => ({ '2027-01-02': { text: 'A short day.' } }),
  getRecording: (id: string) => h.notes.find((r) => r.id === id) ?? null
}))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  return { ...fs, writeSync: (...args: Parameters<typeof fs.writeSync>) => h.write(...args) ?? fs.writeSync(...args) }
})
import { isUnusableOnWindows, noteText, saveNotes } from '../src/main/noteFiles'

const at = (day: number, hour: number): number => new Date(2027, 0, day, hour, 5).getTime()
const note = (id: string, timestamp: number, over = {}): Record<string, unknown> =>
  ({ id, timestamp, duration: 75, status: 'completed', provider: 'openai', transcription: ` text ${id} `, ...over })
const dir = mkdtempSync(join(tmpdir(), 'whisperio-notes-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  h.notes = [note('b', at(2, 14)), note('a', at(2, 9)), note('other', at(3, 9)), note('bad', at(2, 10), { status: 'failed', transcription: undefined })]
  h.ask.mockReset()
  h.warn.mockReset()
  h.write.mockReset()
  h.sealed = false
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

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
    expect(h.ask.mock.calls[0][0]).toMatchObject({
      title: 'Save note', defaultPath: join('docs', 'Whisperio 2027-01-02 09-05.md'), properties: ['showOverwriteConfirmation']
    })
    expect(h.warn).not.toHaveBeenCalled()
  })
  it('saves a day, without the recordings that have no text', async () => {
    const filePath = join(dir, 'day.md')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    expect(await saveNotes({ day: '2027-01-02' }, null)).toBe('saved')
    expect(h.ask.mock.calls[0][0]).toMatchObject({ title: 'Save 2 notes', defaultPath: join('docs', 'Whisperio 2027-01-02.md') })
    const text = readFileSync(filePath, 'utf8')
    expect(text.match(/^## /gm)).toHaveLength(3)
    expect(text).toContain('# 2027-01-02\n\n## Summary by AI\n\nA short day.\n\n## 09:05\n')
    expect(text).not.toContain('text other')
  })
  it('writes nothing when the user cancels, and does not ask when there is no text', async () => {
    h.ask.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await saveNotes({ id: 'a' }, null)).toBe('cancelled')
    for (const answer of [{ canceled: true, filePath: join(dir, 'no.md') }, { canceled: false, filePath: '' }]) {
      h.ask.mockResolvedValue(answer)
      expect(await saveNotes({ id: 'a' }, null)).toBe('cancelled')
    }
    expect(readdirSync(dir)).not.toContain('no.md')
    h.ask.mockClear()
    h.notes.push(note('blank', at(4, 9), { transcription: ' ' }), note('pending', at(4, 9), { status: 'pending' }))
    for (const scope of [{ id: 'bad' }, { id: 'blank' }, { id: 'pending' }, { day: '2027-01-04' }, { id: 'gone' }, { day: '2020-01-01' }, null, { id: 5 }]) expect(await saveNotes(scope, null)).toBe('empty')
    expect(h.ask).not.toHaveBeenCalled()
  })
  it('says when the file could not be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.ask.mockResolvedValue({ canceled: false, filePath: join(dir, 'no', 'such', 'folder.md') })
    expect(await saveNotes({ id: 'a' }, null)).toBe('failed')
  })
  it('keeps the file that was there, and leaves nothing behind, when the disk is full halfway', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const folder = join(dir, 'full')
    mkdirSync(folder)
    const filePath = join(folder, 'old.md')
    writeFileSync(filePath, 'precious')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    h.write.mockReturnValueOnce(3).mockImplementationOnce(() => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
    expect(await saveNotes({ id: 'a' }, null)).toBe('failed')
    expect(readFileSync(filePath, 'utf8')).toBe('precious')
    expect(readdirSync(folder)).toEqual(['old.md'])
    expect(console.error).toHaveBeenCalledWith(expect.any(String), 'ENOSPC')
    expect(await saveNotes({ id: 'a' }, null)).toBe('saved')
    expect(readFileSync(filePath, 'utf8')).toContain('text a')
    expect(readdirSync(folder)).toEqual(['old.md'])
  })
  it.skipIf(process.platform === 'win32')('writes through a link instead of replacing it', async () => {
    const real = join(dir, 'real.md')
    const filePath = join(dir, 'link.md')
    writeFileSync(real, 'old')
    symlinkSync(real, filePath)
    h.ask.mockResolvedValue({ canceled: false, filePath })
    expect(await saveNotes({ id: 'a' }, null)).toBe('saved')
    expect(lstatSync(filePath).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toContain('text a')
  })
  it('says before saving that the file is not encrypted when the history is', async () => {
    h.sealed = true
    h.warn.mockResolvedValue({ response: 1 })
    expect(await saveNotes({ id: 'a' }, null)).toBe('cancelled')
    expect(h.ask).not.toHaveBeenCalled()
    const warning = h.warn.mock.calls[0][0]
    expect(warning).toMatchObject({ message: 'This file will not be encrypted', cancelId: 1 })
    expect(warning.buttons[1]).toBe('Cancel')
    h.warn.mockResolvedValue({ response: 0 })
    const filePath = join(dir, 'open.md')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    expect(await saveNotes({ id: 'a' }, null)).toBe('saved')
    expect(readFileSync(filePath, 'utf8')).toContain('text a')
  })
  it('opens both dialogs on the window that asked, and only once at a time', async () => {
    h.sealed = true
    const win = {} as never
    h.warn.mockResolvedValue({ response: 0 })
    let answer = (_: unknown): void => {}
    h.ask.mockReturnValue(new Promise((done) => { answer = done }))
    const first = saveNotes({ id: 'a' }, win)
    expect(await saveNotes({ id: 'b' }, win)).toBe('cancelled')
    answer({ canceled: true, filePath: '' })
    expect(await first).toBe('cancelled')
    expect(h.warn.mock.calls.map((c) => c[0])).toEqual([win])
    expect(h.ask.mock.calls.map((c) => c[0])).toEqual([win])
  })
  it('takes no path and no text from the window', async () => {
    const filePath = join(dir, 'asked.txt')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    const sent = { id: 'a', filePath: join(dir, 'evil.txt'), path: join(dir, 'evil.txt'), transcription: 'evil' }
    expect(await saveNotes(sent, null)).toBe('saved')
    expect(readFileSync(filePath, 'utf8')).not.toContain('evil')
    expect(readdirSync(dir)).not.toContain('evil.txt')
  })
  it('on Windows, does not say "saved" for a name that Windows cannot use', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const filePath = join(dir, 'NUL.md')
    h.ask.mockResolvedValue({ canceled: false, filePath })
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    expect(await saveNotes({ id: 'a' }, null)).toBe('failed')
    expect(console.error).toHaveBeenCalledWith(expect.any(String), 'EINVAL')
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    expect(await saveNotes({ id: 'a' }, null)).toBe('saved')
  })
})

describe('isUnusableOnWindows', () => {
  it('knows the names Windows keeps, and the signs it does not take', () => {
    for (const name of ['CON', 'nul.md', 'NUL .txt', 'Com1.tar.gz', 'LPT\u00b2.md', 'CONIN$', 'prn.', 'aux', 'note.', 'note ', 'a:b.md', 'a?.md', 'a\tb.md', 'a"b.md']) {
      expect(isUnusableOnWindows(`C:\\notes\\${name}`), name).toBe(true)
    }
    for (const name of ['Whisperio 2027-01-02.md', 'CONCERT.md', 'my con.md', 'COM10.md', 'com.md', '.notes', 'Zażółć gęślą.txt', '(1) a&b.md']) {
      expect(isUnusableOnWindows(`C:\\con.\\${name}`), name).toBe(false)
    }
  })
})
