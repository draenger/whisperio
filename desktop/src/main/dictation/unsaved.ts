import type { AudioPayload } from '../audioFormat'
import type { DictationContext } from '../context'
import type { PasteTarget } from './pasteTarget'

/**
 * Dictations that are not in the history, because "Save recordings" is off or the disk was full, and that gave no text.
 * They wait in memory until the person tries again, saves or discards them. Nothing in this file touches the disk.
 */
export interface UnsavedAudio {
  audio: AudioPayload
  /** The same for a local model. */
  wav: AudioPayload | null
  context: DictationContext | null
  /** When it was recorded. */
  at: number
  /** Its length; 0 when not known. */
  seconds: number
  /** Who got the audio so far. */
  wentTo: string[]
  /** The session that recorded it. On a full disk its first part can be on disk (recordingDrafts.ts). */
  recordedIn?: number
}

interface Waiting extends UnsavedAudio {
  kind: 'dictation' | 'output'
  /** The window it was meant for. */
  target: PasteTarget | null
}

/** On its way to a provider, by dictation session. */
const sending = new Map<number, UnsavedAudio>()
/** The oldest first. */
const waiting: Waiting[] = []

export function holdAudio(sessionId: number, clip: UnsavedAudio): void {
  clip.recordedIn ??= sessionId
  sending.set(sessionId, clip)
}

/** There is a text, or nobody wants one any more. */
export function releaseAudio(sessionId: number): void {
  sending.delete(sessionId)
}

/** No text came of it. True when it waits now. */
export function keepWaiting(sessionId: number, where: Pick<Waiting, 'kind' | 'target'>): boolean {
  const clip = sending.get(sessionId)
  if (!clip) return false
  sending.delete(sessionId)
  waiting.push({ ...clip, ...where })
  return true
}

export const unsavedCount = (): number => waiting.length
export const takeUnsaved = (): Waiting | undefined => waiting.shift()
export function putBackUnsaved(clip: Waiting): void {
  waiting.unshift(clip)
}
