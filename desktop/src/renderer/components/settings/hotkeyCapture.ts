/** Pure hotkey-capture state machine (no DOM), used by the settings shortcut recorder. */

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta'])

export function toAccelerator(key: string): string {
  const map: Record<string, string> = {
    ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    NumLock: 'numlk'
  }
  if (map[key]) return map[key]
  if (key.length === 1) return key.toUpperCase()
  return key
}

export interface KeyLike {
  key: string
  code?: string
}

/**
 * Keys are tracked by physical `code` (falling back to `key`): with Shift held,
 * keydown reports key "A" but keyup after releasing Shift first reports "a",
 * so tracking by `key` leaves the set non-empty and the combo is never committed.
 * The combo is also committed on the FIRST keyup after something was pressed.
 */
export function createHotkeyCapture(): {
  down(e: KeyLike): string
  up(e: KeyLike): string | null
} {
  const pressed = new Map<string, string>() // id -> key
  let best = ''
  const id = (e: KeyLike): string => e.code || e.key
  const build = (): string => {
    const keys = new Set(pressed.values())
    const parts: string[] = []
    if (keys.has('Control')) parts.push('Ctrl')
    if (keys.has('Alt')) parts.push('Alt')
    if (keys.has('Shift')) parts.push('Shift')
    if (keys.has('Meta')) parts.push('Meta')
    for (const k of pressed.values()) if (!MODIFIER_KEYS.has(k)) parts.push(toAccelerator(k))
    return parts.join('+')
  }
  return {
    down(e) {
      pressed.set(id(e), e.key)
      best = build()
      return best
    },
    up(e) {
      pressed.delete(id(e))
      return best ? best : null
    }
  }
}
