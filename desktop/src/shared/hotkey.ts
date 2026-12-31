/** Keys that nobody types text with, so they may be a global hotkey on their own. */
const ALONE = /^(F([1-9]|1\d|2[0-4])|Insert|Pause|ScrollLock|PrintScreen|numlk)$/
const MODIFIER = /^(Ctrl|Alt|Shift|Meta)$/
/** Copy, paste, cut, undo, redo, save, select all: a global hotkey would take them from every program. */
const EVERYDAY = /^(Ctrl|Meta)\+[ACSVXYZ]$/i

/**
 * Why `combo` cannot be a global hotkey, in words for the user, or null when it can. A global hotkey takes
 * the keys away from every other program. `others` are the hotkeys already in use, by their label.
 */
export function hotkeyProblem(combo: string, others: Record<string, string> = {}): string | null {
  const parts = combo.split('+')
  const keys = parts.filter((p) => !MODIFIER.test(p))
  if (keys.length !== 1 || !keys[0]) return 'Use one key together with Ctrl, Alt or Cmd/Win, or a function key.'
  const held = parts.some((p) => p === 'Ctrl' || p === 'Alt' || p === 'Meta')
  if (!held && !ALONE.test(keys[0])) return `${combo} would stop working in every other program. Add Ctrl, Alt or Cmd/Win, or use a function key.`
  if (EVERYDAY.test(combo)) return `${combo} is used by nearly every program, for example to copy or paste. Choose another one.`
  const same = Object.keys(others).find((label) => others[label].toLowerCase() === combo.toLowerCase())
  return same ? `${combo} is already the ${same}. Choose another one.` : null
}
