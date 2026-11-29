/**
 * Windows: make a window clickable without ever taking the foreground
 * (WS_EX_NOACTIVATE), so pressing Stop / Cancel on the recording overlay leaves
 * focus in the app the user is dictating into. Electron's `focusable: false`
 * would do the same but the overlay must stay focusable for getUserMedia.
 */
type SetNoActivate = (hwnd: bigint) => void

let apply: SetNoActivate | null | undefined

function load(): SetNoActivate | null {
  if (process.platform !== 'win32') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const GetWindowLongW = user32.func('int32_t __stdcall GetWindowLongW(intptr_t hWnd, int nIndex)')
    const SetWindowLongW = user32.func('int32_t __stdcall SetWindowLongW(intptr_t hWnd, int nIndex, int32_t value)')
    const GWL_EXSTYLE = -20
    const WS_EX_NOACTIVATE = 0x08000000
    return (hwnd) => {
      SetWindowLongW(hwnd, GWL_EXSTYLE, GetWindowLongW(hwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE)
    }
  } catch (err) {
    console.warn('[Whisperio] no-activate overlay unavailable:', (err as Error)?.message)
    return null
  }
}

export function setNoActivate(win: { getNativeWindowHandle?: () => Buffer }): void {
  if (apply === undefined) apply = load()
  if (!apply || !win.getNativeWindowHandle) return
  try {
    const handle = win.getNativeWindowHandle()
    apply(handle.length >= 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0)))
  } catch (err) {
    console.warn('[Whisperio] could not mark the overlay as non-activating:', (err as Error)?.message)
  }
}
