/**
 * Pinned target window: the user assigns one specific window and every
 * dictation is delivered there, no matter which window has focus. Pure logic —
 * the native window catalog and the settings store are injected.
 */
import type { WindowCatalog, WindowInfo } from './targetWindow'

export type PinnedWindow = WindowInfo

export interface PinnedStatus extends PinnedWindow {
  /** false when the pinned window cannot be found right now. */
  available: boolean
}

/**
 * 'none'    - nothing pinned (or unsupported platform): use the normal paste flow.
 * 'ready'   - the pinned window is in the foreground, paste there.
 * 'missing' - pinned window not found; do NOT paste anywhere else.
 * 'failed'  - found but Windows refused to focus it; do NOT paste.
 */
export type PinnedDelivery = 'none' | 'ready' | 'missing' | 'failed'

export interface PinnedStore {
  get(): PinnedWindow | null
  set(pin: PinnedWindow | null): void
}

/**
 * Find the pinned window among the open ones. The handle wins while it still
 * belongs to the same program; after that program restarts, only an exact and
 * unambiguous title match counts. Never guesses "some other window of the same
 * app" — with dictate-and-send that would message the wrong conversation.
 */
export function matchPinned(pin: PinnedWindow, open: WindowInfo[]): WindowInfo | null {
  const byId = open.find((w) => w.id === pin.id && w.processName === pin.processName)
  if (byId) return byId
  const byTitle = open.filter((w) => w.processName === pin.processName && w.title === pin.title)
  return byTitle.length === 1 ? byTitle[0] : null
}

export interface PinnedWindowController {
  supported: boolean
  list(): WindowInfo[]
  status(): PinnedStatus | null
  pin(id: number): PinnedStatus | null
  unpin(): void
  /** Hotkey behaviour: pin the foreground window; pressing it on the pinned one unpins. */
  toggleForeground(): 'pinned' | 'unpinned' | 'ignored'
  /** Bring the pinned window forward before pasting. */
  deliver(): PinnedDelivery
  /** True while the pinned window still has focus (re-checked before each keystroke). */
  isForeground(): boolean
}

export function createPinnedWindowController(
  native: WindowCatalog | null,
  store: PinnedStore,
  onChange: () => void = () => {}
): PinnedWindowController {
  const warn = (what: string, err: unknown): void =>
    console.warn(`[Whisperio] pinned window ${what} failed:`, (err as Error)?.message)

  /** Current live match; keeps the stored handle/title fresh so it survives restarts. */
  function resolve(): WindowInfo | null {
    const pin = store.get()
    if (!native || !pin) return null
    try {
      const direct = native.describe(pin.id)
      const found =
        direct && direct.processName === pin.processName ? direct : matchPinned(pin, native.list())
      if (found && (found.id !== pin.id || (found.title && found.title !== pin.title))) {
        store.set({ ...found, title: found.title || pin.title })
        onChange()
      }
      return found
    } catch (err) {
      warn('lookup', err)
      return null
    }
  }

  function status(): PinnedStatus | null {
    if (!native || !store.get()) return null
    const found = resolve()
    const pin = store.get()
    return pin ? { ...pin, available: found !== null } : null
  }

  function pin(id: number): PinnedStatus | null {
    if (!native) return null
    try {
      const info = native.describe(id)
      if (!info || native.isOwnWindow(id)) return null
      store.set(info)
      onChange()
      return { ...info, available: true }
    } catch (err) {
      warn('assign', err)
      return null
    }
  }

  function unpin(): void {
    if (!store.get()) return
    store.set(null)
    onChange()
  }

  return {
    supported: native !== null,
    list: () => {
      try {
        return native?.list() ?? []
      } catch (err) {
        warn('listing', err)
        return []
      }
    },
    status,
    pin,
    unpin,
    toggleForeground: () => {
      if (!native) return 'ignored'
      const current = resolve()
      const fg = native.getForeground()
      if (current && current.id === fg) {
        unpin()
        return 'unpinned'
      }
      return fg && pin(fg) ? 'pinned' : 'ignored'
    },
    deliver: () => {
      if (!native || !store.get()) return 'none'
      const found = resolve()
      if (!found) return 'missing'
      try {
        if (native.getForeground() === found.id) return 'ready'
        return native.focus(found.id) ? 'ready' : 'failed'
      } catch (err) {
        warn('focus', err)
        return 'failed'
      }
    },
    isForeground: () => {
      const pinned = store.get()
      try {
        return !!native && !!pinned && native.getForeground() === pinned.id
      } catch (err) {
        warn('check', err)
        return false
      }
    }
  }
}
