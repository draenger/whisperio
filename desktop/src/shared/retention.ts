/** When the audio takes more than this, the oldest recordings are deleted, with their text. */
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024

/** The choices for "Delete old recordings", in days. 0 = never. */
export const DELETE_AFTER_DAYS: readonly number[] = [0, 7, 30, 90, 365]
