import { randomBytes } from 'crypto'
import { realpathSync } from 'fs'
import { dirname, join } from 'path'
import { app, BrowserWindow, dialog, type MessageBoxOptions, type SaveDialogOptions } from 'electron'
import { atomicWriteFileSync } from './audioVault'
import { getDigests, getRecording, getRecordings, historyIsSealed, type RecordingEntry } from './recordingStore'
import { PROVIDER_LABELS } from './stt/chosen'

/** What to save: one recording, or every one of a day (YYYY-MM-DD, local time). */
export type NoteScope = { id: string } | { day: string }
export type NoteFileResult = 'saved' | 'cancelled' | 'empty' | 'failed'

const two = (n: number): string => String(n).padStart(2, '0')
export const dayOf = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
export const timeOf = (d: Date, sep = ':'): string => `${two(d.getHours())}${sep}${two(d.getMinutes())}`

export const hasText = (r: RecordingEntry): boolean => r.status === 'completed' && !!r.transcription?.trim()

function lengthOf(seconds: number): string {
  const s = Math.round(seconds)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

/** The notes as a file, oldest first. Markdown for ".md", the same without the marks for anything else. */
export function noteText(notes: RecordingEntry[], markdown: boolean, summary?: string): string {
  const heading = (marks: string, text: string): string => (markdown ? `${marks} ${text}` : text)
  const sorted = [...notes].sort((a, b) => a.timestamp - b.timestamp)
  const day = sorted.length > 1
  const parts = sorted.map((r) => {
    const at = new Date(r.timestamp)
    const made = [lengthOf(r.duration), (PROVIDER_LABELS as Record<string, string>)[r.provider]].filter(Boolean).join(', ')
    const lines = [heading(day ? '##' : '#', day ? timeOf(at) : `${dayOf(at)} ${timeOf(at)}`), made, '', r.transcription!.trim()]
    if (r.cleanedText?.trim()) {
      lines.push('', heading(day ? '###' : '##', `Cleaned up${r.cleanedWith ? ` (${r.cleanedWith})` : ''}`), '', r.cleanedText.trim())
    }
    return lines.join('\n')
  })
  if (day && summary) parts.unshift(`${heading('##', 'Summary by AI')}\n\n${summary.trim()}`)
  if (day) parts.unshift(heading('#', dayOf(new Date(sorted[0].timestamp))))
  return parts.join('\n\n') + '\n'
}

/**
 * Names Windows keeps for devices, or cannot open again once they exist. Node can still create them, or send the
 * text to a device or a hidden stream, and report success.
 */
export function isUnusableOnWindows(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? ''
  return /[<>:"|?*\x00-\x1f]|[. ]$/.test(name) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\.|$)/i.test(name)
}

/** Puts the whole text in place at once, so a write that fails halfway leaves the file that was there. */
function writeNoteFile(path: string, text: string): void {
  if (process.platform === 'win32' && isUnusableOnWindows(path)) throw Object.assign(new Error(), { code: 'EINVAL' })
  let target = path
  try { target = realpathSync(path) } catch { /* a new file */ }
  atomicWriteFileSync(target, join(dirname(target), `whisperio-${randomBytes(6).toString('hex')}.tmp`), Buffer.from(text, 'utf8'))
}

let asking = false

/** One save at a time: a second click must not open a second dialog. */
export async function saveNotes(scope: unknown, win: BrowserWindow | null): Promise<NoteFileResult> {
  if (asking) return 'cancelled'
  asking = true
  try {
    return await askAndSave(scope, win)
  } finally {
    asking = false
  }
}

/** Asks where to save and writes the file. Only the main process picks the path: the window sends no path. */
async function askAndSave(scope: unknown, win: BrowserWindow | null): Promise<NoteFileResult> {
  const { id, day } = (scope ?? {}) as { id?: unknown; day?: unknown }
  let notes: RecordingEntry[] = []
  if (typeof id === 'string') notes = [getRecording(id)].filter((r) => r !== null)
  else if (typeof day === 'string') notes = getRecordings().filter((r) => dayOf(new Date(r.timestamp)) === day)
  notes = notes.filter(hasText)
  if (notes.length === 0) return 'empty'

  if (historyIsSealed()) {
    const warning: MessageBoxOptions = {
      type: 'warning',
      title: 'Whisperio',
      message: 'This file will not be encrypted',
      detail: 'Your history is encrypted, but anyone who can open this file can read it.',
      buttons: ['Choose where to save', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }
    const { response } = await (win ? dialog.showMessageBox(win, warning) : dialog.showMessageBox(warning))
    if (response !== 0) return 'cancelled'
  }

  const first = new Date(Math.min(...notes.map((r) => r.timestamp)))
  const name = typeof id === 'string' ? `Whisperio ${dayOf(first)} ${timeOf(first, '-')}` : `Whisperio ${dayOf(first)}`
  const options: SaveDialogOptions = {
    title: notes.length === 1 ? 'Save note' : `Save ${notes.length} notes`,
    defaultPath: join(app.getPath('documents'), `${name}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Plain text', extensions: ['txt'] }],
    // Windows and macOS always ask before replacing a file, Linux only with this.
    properties: ['showOverwriteConfirmation']
  }
  const { canceled, filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
  if (canceled || !filePath) return 'cancelled'
  try {
    writeNoteFile(filePath, noteText(notes, /\.(md|markdown)$/i.test(filePath), typeof day === 'string' ? getDigests()[day]?.text : undefined))
    return 'saved'
  } catch (err) {
    console.error('[Whisperio] The notes were not saved:', (err as NodeJS.ErrnoException).code ?? 'unknown')
    return 'failed'
  }
}
