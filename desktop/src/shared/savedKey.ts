/**
 * What a window gets in place of a stored API key: which one it is and how it ends, never the key. It is not empty, so
 * "is there a key?" works as before, and sending it back means "the one you have". Only main can turn it into the key.
 */
const MARK = '\u2022\u2022saved:'

/** Four characters are enough to tell two keys apart. Of a short one they would be too much. */
const ending = (key: string): string => (key.length >= 16 ? key.slice(-4) : '')

export const savedKey = (field: string, key: string): string => (key.trim() ? `${MARK}${field}:${ending(key.trim())}` : '')
export const isSavedKey = (value: unknown): value is string => typeof value === 'string' && value.startsWith(MARK)
export const savedField = (value: string): string => value.slice(MARK.length).split(':')[0]
export const savedEnding = (value: string): string => value.slice(MARK.length).split(':').slice(1).join(':')
