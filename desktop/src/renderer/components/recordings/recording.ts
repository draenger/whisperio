/** What the recordings views know about a recording. */
import { dayKey } from '../../../shared/week'

// Group-conversation mode (multi-speaker transcription) — mirrors
// src/main/dictation/conversation.ts's SpeakerSegment exactly. See that
// module's doc comment for the folding semantics that produced these.
interface SpeakerSegment {
  speaker: string
  start: number
  end: number
  text: string
  originalText?: string
}

export interface RecordingEntry {
  /** The copy of a file that the user gave. */
  fromFile?: true
  id: string
  filename: string
  filepath: string
  timestamp: number
  duration: number
  status: 'completed' | 'failed' | 'pending'
  provider: string
  transcription?: string
  error?: string
  size: number
  // ROUGH-FIRST on-demand cleanup result (v1.4 PR2) — additive, absent on
  // recordings that were never run through "Clean up". See recordingStore.ts.
  cleanedText?: string
  cleanedWith?: string
  // Group-conversation mode — additive, absent on plain recordings. See
  // recordingStore.ts's RecordingEntry.segments doc comment.
  segments?: SpeakerSegment[]
  speakerNames?: Record<string, string>
  category?: string
  audioWentTo?: string[]
  audioRemoved?: 'space'
  originalText?: string
  editedAt?: number
  cleanedAt?: number
}

/** Stable speaker-id ordering + "Speaker N" fallback naming — mirrors
 * dictation/conversation.ts's speakerOrder()/displayName() (kept as a small
 * renderer-local copy per this file's existing "preload/renderer own their
 * types" convention rather than importing a main-process module). */
export function speakerOrderOf(segments: SpeakerSegment[]): string[] {
  const seen: string[] = []
  for (const s of segments) {
    if (!seen.includes(s.speaker)) seen.push(s.speaker)
  }
  return seen
}

export function speakerDisplayName(speaker: string, names: Record<string, string>, order: string[]): string {
  const name = names[speaker]?.trim()
  if (name) return name
  const idx = order.indexOf(speaker)
  return idx !== -1 ? `Speaker ${idx + 1}` : speaker
}

/* ─── ROUGH-FIRST on-demand cleanup (v1.4 PR2) ───
 *
 * By default (settings.cleanupAuto === false) the raw transcript pastes
 * instantly after dictation — this panel is where cleanup becomes something
 * you ask for afterward, per recording: plain full/light cleanup, one of the
 * user's "format to X" templates, or a one-off custom instruction. Fail-soft
 * mirrors the auto path's invariant, just surfaced differently: a provider
 * failure never throws or shows an error dialog, it shows a quiet inline
 * "AI unreachable — raw kept" hint next to the action instead.
 */

export type CleanupMode = 'off' | 'light' | 'full'

export interface CleanupTemplate {
  id: string
  name: string
  prompt: string
}

export interface CleanupRequestOptions {
  mode?: CleanupMode
  templateId?: string
  customInstruction?: string
}

export interface CleanupUIResult {
  text: string
  ok: boolean
  cleanedWith: string
}

export const STATUS_LABELS: Record<RecordingEntry['status'], string> = {
  completed: 'Completed',
  failed: 'Failed',
  pending: 'Pending'
}

/** It was transcribed, and there was nothing to write down. Neither a success nor a failure. */
export const hasNoSpeech = (rec: RecordingEntry): boolean => rec.status === 'completed' && !rec.transcription?.trim() && !rec.segments?.length
export const statusLabel = (rec: RecordingEntry): string => (hasNoSpeech(rec) ? 'No speech' : STATUS_LABELS[rec.status])

export function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'ogg') return 'audio/ogg'
  if (ext === 'm4a') return 'audio/mp4'
  return 'audio/webm'
}

export const formatDate = (timestamp: number): string => {
  const d = new Date(timestamp)
  const pad = (n: number): string => n.toString().padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** A day (YYYY-MM-DD) for people: "Today", "Yesterday", "Sun, 10 Mar 2024". */
export const dayName = (day: string, now = new Date()): string => {
  if (day === dayKey(now)) return 'Today'
  if (day === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday'
  return new Date(`${day}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}

// Group key for recordings:deleteByDate — deliberately independent of
// formatDate's display string above. Must match recordingStore.ts's
// deleteRecordingsByDate grouping exactly (local time, zero-padded,
// YYYY-MM-DD) or a day header's "Delete this day" would delete the wrong
// set of recordings.
export const dayKeyOf = (timestamp: number): string => {
  const d = new Date(timestamp)
  const pad = (n: number): string => n.toString().padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export const truncateText = (text: string, maxLen: number = 400): string => {
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen) + '...'
}

export const formatSize = (bytes: number): string => {
  if (!bytes) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
