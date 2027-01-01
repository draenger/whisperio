import { writeFile } from 'fs/promises'
import { join } from 'path'
import { app, BrowserWindow, dialog } from 'electron'
import { getDigests, getRecording, getRecordings, type RecordingEntry } from './recordingStore'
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

/** Asks where to save and writes the file. Only the main process picks the path: the window sends no path. */
export async function saveNotes(scope: unknown, win: BrowserWindow | null): Promise<NoteFileResult> {
  const { id, day } = (scope ?? {}) as { id?: unknown; day?: unknown }
  let notes: RecordingEntry[] = []
  if (typeof id === 'string') notes = [getRecording(id)].filter((r) => r !== null)
  else if (typeof day === 'string') notes = getRecordings().filter((r) => dayOf(new Date(r.timestamp)) === day)
  notes = notes.filter(hasText)
  if (notes.length === 0) return 'empty'

  const first = new Date(Math.min(...notes.map((r) => r.timestamp)))
  const name = typeof id === 'string' ? `Whisperio ${dayOf(first)} ${timeOf(first, '-')}` : `Whisperio ${dayOf(first)}`
  const options = {
    title: notes.length === 1 ? 'Save note' : `Save ${notes.length} notes`,
    defaultPath: join(app.getPath('documents'), `${name}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Plain text', extensions: ['txt'] }]
  }
  const { canceled, filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
  if (canceled || !filePath) return 'cancelled'
  try {
    await writeFile(filePath, noteText(notes, /\.(md|markdown)$/i.test(filePath), typeof day === 'string' ? getDigests()[day]?.text : undefined), 'utf8')
    return 'saved'
  } catch (err) {
    console.error('[Whisperio] The notes were not saved:', (err as NodeJS.ErrnoException).code ?? 'unknown')
    return 'failed'
  }
}
