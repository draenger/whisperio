import type { AudioPayload } from '../audioFormat'
import type { DictationContext } from '../context'
import type { PasteTarget } from './pasteTarget'

/**
 * Dictations that are not in the history, because "Save recordings" is off or the disk was full, and that gave no text.
 * They wait in memory until the person tries again, saves or discards them. Nothing in this file touches the disk.
 * One that is in the history waits here too, but only for a moment: to be tried again without opening Recordings.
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
  /** Text from before this audio, that the person has already: it was pasted while they spoke. */
  before?: string
  /** Why there is no text, in a few words. */
  why?: string
  /** Set when it is in the history already. */
  recordingId?: string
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

/** No text came of it. Says whether it waits now, and whether the history has it. */
export function keepWaiting(sessionId: number, where: Pick<Waiting, 'kind' | 'target'>, why?: string): false | 'unsaved' | 'saved' {
  const clip = sending.get(sessionId)
  if (!clip) return false
  sending.delete(sessionId)
  waiting.push({ ...clip, ...where, why: why || clip.why })
  return clip.recordingId ? 'saved' : 'unsaved'
}

export const unsavedCount = (): number => waiting.length
/** The one the bar shows is in the history. */
export const firstIsSaved = (): boolean => !!waiting[0]?.recordingId
export const firstWhy = (): string => waiting[0]?.why ?? ''
/** They are not lost: Recordings has them. */
export function forgetSaved(): boolean {
  const before = waiting.length
  for (let i = before - 1; i >= 0; i--) if (waiting[i].recordingId) waiting.splice(i, 1)
  return waiting.length < before
}
export const takeUnsaved = (): Waiting | undefined => waiting.shift()
export function putBackUnsaved(clip: Waiting): void {
  waiting.unshift(clip)
}
