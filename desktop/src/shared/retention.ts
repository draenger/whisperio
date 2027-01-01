/** When the audio takes more than this, the oldest is deleted. The texts stay, and so does audio that has no text yet. */
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024

/** Nobody loses audio without a word: it is said this long before the first time. */
export const SPACE_NOTICE_DAYS = 7
/** It is said from this share of the limit on, so that few get above it before the week is over: 1.7 and older delete whole
 * recordings above it, with their text, when somebody goes back to them. */
export const SPACE_NOTICE_SHARE = 0.85
/** When the first audio may go, from the time it was said. */
export const roomIsMadeFrom = (noticeAt: number): number => noticeAt + SPACE_NOTICE_DAYS * 86_400_000

/** Without a text the audio is all there is. */
export const hasText = (r: { status: string; transcription?: string }): boolean => r.status === 'completed' && !!r.transcription?.trim()

/** In bytes. `waiting` has no text yet; `crowded` = it takes so much that little room is left for the rest. */
export function audioSpace(recordings: readonly { provider: string; status: string; transcription?: string; size: number }[]): { dictations: number; conversations: number; waiting: number; crowded: boolean } {
  const space = { dictations: 0, conversations: 0, waiting: 0, crowded: false }
  for (const r of recordings) {
    const size = r.size || 0
    space[r.provider === 'conversation' ? 'conversations' : 'dictations'] += size
    if (!hasText(r)) space.waiting += size
  }
  space.crowded = space.waiting > MAX_AUDIO_BYTES / 2
  return space
}

/** The choices for "Delete old recordings", in days. 0 = never. */
export const DELETE_AFTER_DAYS: readonly number[] = [0, 7, 30, 90, 365]
