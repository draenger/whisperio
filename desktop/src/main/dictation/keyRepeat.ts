/** A held key repeats faster than this. */
const REPEAT_GAP_MS = 120
/** ... after a first pause of at most this. */
const FIRST_REPEAT_MS = 700

/**
 * On Linux a hotkey that is held down arrives again and again, and each time it would start or stop a recording.
 * Lets the first press through and drops the repeats. Windows and macOS report a held key once.
 */
export function withoutKeyRepeat<T>(action: () => T, platform: () => string = () => process.platform): () => T | undefined {
  let last = -Infinity
  let repeating = false
  return () => {
    if (platform() !== 'linux') return action()
    const now = Date.now()
    const gap = now - last
    last = now
    if (gap < REPEAT_GAP_MS) { repeating = true; return undefined }
    // The first repeat comes after a pause that a quick second press could have as well.
    if (!repeating && gap < FIRST_REPEAT_MS) return undefined
    repeating = false
    return action()
  }
}
