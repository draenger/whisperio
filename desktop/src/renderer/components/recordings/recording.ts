/** What the recordings views know about a recording. */

// Group-conversation mode (multi-speaker transcription) — mirrors
// src/main/dictation/conversation.ts's SpeakerSegment exactly. See that
// module's doc comment for the folding semantics that produced these.
interface SpeakerSegment {
  speaker: string
  start: number
  end: number
  text: string
}

export interface RecordingEntry {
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

export function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'ogg') return 'audio/ogg'
  if (ext === 'm4a') return 'audio/mp4'
  return 'audio/webm'
}
