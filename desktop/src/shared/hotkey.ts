/** Keys that nobody types text with, so they may be a global hotkey on their own. */
const ALONE = /^(F([1-9]|1\d|2[0-4])|Insert|Pause|ScrollLock|PrintScreen|numlk)$/
const MODIFIER = /^(Ctrl|Alt|Shift|Meta)$/

/**
 * A global hotkey takes the key away from every other program. "A" alone, or "Shift+A", would make it
 * impossible to type that letter anywhere, so one ordinary key needs Ctrl, Alt or Cmd/Win with it.
 */
export function isSafeHotkey(combo: string): boolean {
  const parts = combo.split('+')
  const keys = parts.filter((p) => !MODIFIER.test(p))
  if (keys.length !== 1 || !keys[0]) return false
  return ALONE.test(keys[0]) || parts.some((p) => p === 'Ctrl' || p === 'Alt' || p === 'Meta')
}
