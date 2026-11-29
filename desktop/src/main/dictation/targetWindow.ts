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

export interface WindowInfo {
  /** Native handle; only valid while that window exists. */
  id: number
  title: string
  /** Executable file name, e.g. "Code.exe" ('' when it cannot be read). */
  processName: string
}

/** NativeWindows plus enumeration, needed by the pinned-window feature. */
export interface WindowCatalog extends NativeWindows {
  /** Top-level, visible, titled windows of OTHER processes. */
  list(): WindowInfo[]
  /** Info for one handle, or null if it is gone. */
  describe(hwnd: number): WindowInfo | null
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
export function createWindowsNative(): WindowCatalog | null {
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
    const keybd_event = user32.func(
      'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'
    )
    const SW_RESTORE = 9
    // Unassigned virtual key: no application reacts to it, but sending it makes this
    // process the source of the last input event, which Windows requires before it
    // lets a background process change the foreground window.
    const VK_UNASSIGNED = 0xe8
    const KEYEVENTF_KEYUP = 0x0002
    const IsWindowVisible = user32.func('int __stdcall IsWindowVisible(intptr_t hWnd)')
    const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t hWnd, uint32_t uCmd)')
    const GetWindowLongW = user32.func('int32_t __stdcall GetWindowLongW(intptr_t hWnd, int nIndex)')
    const GetWindowTextW = user32.func(
      'int __stdcall GetWindowTextW(intptr_t hWnd, _Out_ uint8_t *lpString, int nMaxCount)'
    )
    const EnumProc = koffi.proto('int __stdcall WhisperioEnumWindowsProc(intptr_t hWnd, intptr_t lParam)')
    const EnumWindows = user32.func('__stdcall', 'EnumWindows', 'int', [koffi.pointer(EnumProc), 'intptr_t'])
    const OpenProcess = kernel32.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)')
    const CloseHandle = kernel32.func('int __stdcall CloseHandle(intptr_t handle)')
    const QueryFullProcessImageNameW = kernel32.func(
      'int __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, _Out_ uint8_t *name, _Inout_ uint32_t *size)'
    )
    // Cloaked = on another virtual desktop or a suspended UWP shell window.
    const DwmGetWindowAttribute = koffi
      .load('dwmapi.dll')
      .func('int32_t __stdcall DwmGetWindowAttribute(intptr_t hWnd, uint32_t attr, _Out_ int32_t *value, uint32_t size)')
    const GW_OWNER = 4
    const GWL_EXSTYLE = -20
    const WS_EX_TOOLWINDOW = 0x80
    const DWMWA_CLOAKED = 14
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    const pidOf = (h: number): number => {
      const pid = [0]
      GetWindowThreadProcessId(h, pid)
      return pid[0]
    }
    const titleOf = (h: number): string => {
      const buf = Buffer.alloc(1024)
      const len = GetWindowTextW(h, buf, 512)
      return len > 0 ? buf.toString('utf16le', 0, len * 2) : ''
    }
    const processNameOf = (pid: number): string => {
      const proc = Number(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid))
      if (!proc) return ''
      try {
        const buf = Buffer.alloc(2048)
        const size = [1024]
        if (!QueryFullProcessImageNameW(proc, 0, buf, size)) return ''
        return buf.toString('utf16le', 0, size[0] * 2).split('\\').pop() ?? ''
      } finally {
        CloseHandle(proc)
      }
    }
    const describe = (h: number): WindowInfo | null => {
      if (!h || IsWindow(h) === 0) return null
      return { id: h, title: titleOf(h), processName: processNameOf(pidOf(h)) }
    }

    return {
      describe,
      list: () => {
        const out: WindowInfo[] = []
        EnumWindows((hwnd: number | bigint) => {
          const h = Number(hwnd)
          if (!IsWindowVisible(h) || Number(GetWindow(h, GW_OWNER))) return 1
          if (GetWindowLongW(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) return 1
          const cloaked = [0]
          if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return 1
          if (pidOf(h) === process.pid) return 1
          const info = describe(h)
          // "Program Manager" is the desktop itself, never a paste target.
          if (info && info.title && info.title !== 'Program Manager') out.push(info)
          return 1
        }, 0)
        return out
      },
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
        if (Number(GetForegroundWindow()) === h) return true
        keybd_event(VK_UNASSIGNED, 0, 0, 0)
        keybd_event(VK_UNASSIGNED, 0, KEYEVENTF_KEYUP, 0)
        SetForegroundWindow(h)
        return Number(GetForegroundWindow()) === h
      }
    }
  } catch (err) {
    console.warn('[Whisperio] Window lock unavailable:', (err as Error)?.message)
    return null
  }
}
