/** Keys that nobody types text with, so they may be a global hotkey on their own. */
const ALONE = /^(F([1-9]|1\d|2[0-4])|Insert|Pause|ScrollLock|PrintScreen|numlk)$/
/** Play, next, previous and stop, also as a button on a headset. Nobody types with them either. */
const MEDIA = /^Media(PlayPause|NextTrack|PreviousTrack|Stop)$/
/** Also together with Ctrl, Alt or Shift. */
export const isMediaKey = (combo: string | null): boolean => MEDIA.test(combo?.split('+').pop() ?? '')
const MODIFIER = /^(Ctrl|Alt|Shift|Meta)$/
/** Copy, paste, undo, save, close, new, tab, submit...: a global hotkey would take them from every program. */
const EVERYDAY = /^((Ctrl|Meta)\+([ACFNPSTVWXYZ]|Enter|Tab|Backspace|Delete|Left|Right|Up|Down|Home|End)|Alt\+(Tab|F4))$/i
/** AltGr reaches Windows as Ctrl+Alt; with these keys it types a letter in Polish, German, French or Spanish. */
const ALTGR = /^Ctrl\+Alt\+(Shift\+)?[ACELNOSUXZQ0-9]$/i
const isMac = (): boolean => /mac/i.test((globalThis as { navigator?: { platform?: string } }).navigator?.platform ?? '')

const HELD = /^(Ctrl|Alt|Meta)$/

/** One ordinary key without Ctrl, Alt or Cmd/Win: nobody could type it any more. Older versions accepted that. */
export function blocksTyping(combo: string): boolean {
  const parts = combo.split('+')
  const keys = parts.filter((p) => !MODIFIER.test(p))
  return keys.length === 1 && !!keys[0] && !ALONE.test(keys[0]) && !MEDIA.test(keys[0]) && !parts.some((p) => HELD.test(p))
}

/**
 * Why `combo` cannot be a global hotkey, in words for the user, or null when it can. A global hotkey takes
 * the keys away from every other program. `others` are the hotkeys already in use, by their label.
 */
export function hotkeyProblem(combo: string, others: Record<string, string> = {}): string | null {
  const parts = combo.split('+')
  const keys = parts.filter((p) => !MODIFIER.test(p))
  if (keys.length !== 1 || !keys[0]) return 'Use one key together with Ctrl, Alt or Cmd/Win, or a function key.'
  if (blocksTyping(combo)) return `${combo} would stop working in every other program. Add Ctrl, Alt or Cmd/Win, or use a function key.`
  if (EVERYDAY.test(combo)) return `${combo} is used by nearly every program, for example to copy, close or send. Choose another one.`
  if (!isMac() && ALTGR.test(combo)) return `${combo} types a special letter such as \u0105, \u20ac or @ on some keyboards. Choose another one.`
  const same = Object.keys(others).find((label) => others[label].toLowerCase() === combo.toLowerCase())
  return same ? `${combo} is already the ${same}. Choose another one.` : null
}

/** Command Mode had this until 1.6.1 without anybody choosing it. It takes copying away from terminals. */
export const LEGACY_COMMAND_HOTKEY = 'Ctrl+Shift+C'
