/**
 * Target-window lock: remember which window had focus when dictation started
 * and give it focus again before pasting. The native layer is injected so the
 * decision logic is unit-testable; the Windows (koffi) backend is below.
 */

export interface NativeWindows {
  /** Current foreground window handle, or 0. */
  getForeground(): number
  /** True if the handle still refers to an existing window. */
  isWindow(hwnd: number): boolean
  /** True if the window belongs to this app (never lock our own overlay/settings). */
  isOwnWindow(hwnd: number): boolean
  /** Bring the window to the foreground. Returns true if it now is foreground. */
  focus(hwnd: number): boolean
}

export type RestoreResult = 'disabled' | 'none' | 'already' | 'restored' | 'missing' | 'failed'

export interface TargetWindowController {
  capture(): void
  restore(): RestoreResult
  clear(): void
}

export function createTargetWindowController(
  native: NativeWindows | null,
  opts: { isEnabled: () => boolean; onMissing?: (result: 'missing' | 'failed') => void }
): TargetWindowController {
  let target = 0
  return {
    capture(): void {
      target = 0
      if (!native || !opts.isEnabled()) return
      try {
        const h = native.getForeground()
        if (h && !native.isOwnWindow(h)) target = h
      } catch (err) {
        console.warn('[Whisperio] captureTargetWindow failed:', (err as Error)?.message)
      }
    },
    restore(): RestoreResult {
      if (!native || !opts.isEnabled()) return 'disabled'
      if (!target) return 'none'
      const h = target
      try {
        if (!native.isWindow(h)) {
          target = 0
          opts.onMissing?.('missing')
          return 'missing'
        }
        if (native.getForeground() === h) return 'already'
        if (native.focus(h)) return 'restored'
        opts.onMissing?.('failed')
        return 'failed'
      } catch (err) {
        console.warn('[Whisperio] restoreTargetWindow failed:', (err as Error)?.message)
        return 'failed'
      }
    },
    clear(): void {
      target = 0
    }
  }
}

/**
 * Clicking the overlay's Stop / Cancel makes the overlay the foreground window.
 * While recording, this keeps track of the user's own foreground window so that
 * focus can be handed straight back.
 */
export function createFocusKeeper(native: NativeWindows | null): { remember(): void; giveBack(): void } {
  let last = 0
  return {
    remember(): void {
      try {
        const h = native?.getForeground() ?? 0
        if (h && !native!.isOwnWindow(h)) last = h
      } catch (err) {
        console.warn('[Whisperio] could not read the foreground window:', (err as Error)?.message)
      }
    },
    giveBack(): void {
      try {
        if (!native || !last || !native.isWindow(last)) return
        const h = native.getForeground()
        // only when one of our own windows took the focus
        if (h !== last && (!h || native.isOwnWindow(h))) native.focus(last)
      } catch (err) {
        console.warn('[Whisperio] could not return the focus:', (err as Error)?.message)
      }
    }
  }
}

/** Windows backend via koffi (already a dependency). Returns null elsewhere or on load failure. */
export function createWindowsNative(): NativeWindows | null {
  if (process.platform !== 'win32') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const kernel32 = koffi.load('kernel32.dll')
    const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()')
    const IsWindow = user32.func('int __stdcall IsWindow(intptr_t hWnd)')
    const IsIconic = user32.func('int __stdcall IsIconic(intptr_t hWnd)')
    const ShowWindow = user32.func('int __stdcall ShowWindow(intptr_t hWnd, int nCmdShow)')
    const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr_t hWnd)')
    const GetWindowThreadProcessId = user32.func(
      'uint32_t __stdcall GetWindowThreadProcessId(intptr_t hWnd, _Out_ uint32_t *lpdwProcessId)'
    )
    const AttachThreadInput = user32.func(
      'int __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, int fAttach)'
    )
    const GetCurrentThreadId = kernel32.func('uint32_t __stdcall GetCurrentThreadId()')
    const SW_RESTORE = 9

    return {
      getForeground: () => Number(GetForegroundWindow()),
      isWindow: (h) => IsWindow(h) !== 0,
      isOwnWindow: (h) => {
        const pid = [0]
        GetWindowThreadProcessId(h, pid)
        return pid[0] === process.pid
      },
      focus: (h) => {
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE)
        if (SetForegroundWindow(h)) return Number(GetForegroundWindow()) === h
        // Windows blocks foreground steals from background processes: attach our
        // input queue to the current foreground thread, then retry.
        const fg = Number(GetForegroundWindow())
        const fgThread = fg ? GetWindowThreadProcessId(fg, [0]) : 0
        const me = GetCurrentThreadId()
        if (fgThread && fgThread !== me) AttachThreadInput(me, fgThread, 1)
        try {
          SetForegroundWindow(h)
        } finally {
          if (fgThread && fgThread !== me) AttachThreadInput(me, fgThread, 0)
        }
        return Number(GetForegroundWindow()) === h
      }
    }
  } catch (err) {
    console.warn('[Whisperio] Window lock unavailable:', (err as Error)?.message)
    return null
  }
}
