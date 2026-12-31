import type { NativeWindows } from './nativeWindows'

/** The window a dictation started in. The process id tells a closed window from a new one with the same number. */
export interface PasteTarget {
  hwnd: number
  pid: number
}

export type PasteProblem = 'closed' | 'unreachable' | 'password'

export function windowInFront(native: NativeWindows | null, isOverlay: (hwnd: number) => boolean): PasteTarget | null {
  const hwnd = native?.getForeground() ?? 0
  if (!hwnd || isOverlay(hwnd)) return null
  const pid = native!.pidOf(hwnd)
  return pid ? { hwnd, pid } : null
}

/** A window that has just come to the front needs a moment to put the cursor back. */
const SETTLE_MS = 50

/**
 * Make sure that the next keystroke goes to the right place, or say why it must not be sent.
 * `target` undefined = wherever the user is now.
 */
export async function reachWindow(
  native: NativeWindows,
  target: PasteTarget | null | undefined
): Promise<{ hwnd: number } | { problem: PasteProblem }> {
  if (target === null) return { problem: 'unreachable' }
  if (target) {
    if (native.pidOf(target.hwnd) !== target.pid) return { problem: 'closed' }
    if (native.getForeground() !== target.hwnd) {
      if (!native.focus(target.hwnd)) return { problem: 'unreachable' }
      await new Promise((r) => setTimeout(r, SETTLE_MS))
    }
  }
  const hwnd = target?.hwnd ?? native.getForeground()
  if (await native.isPasswordField(hwnd)) return { problem: 'password' }
  // The check took a moment, and the user may have gone on.
  return native.getForeground() === hwnd ? { hwnd } : { problem: 'unreachable' }
}

export function notPastedText(problem: PasteProblem, inHistory: boolean): string {
  const why = {
    closed: 'The window you started in is closed.',
    unreachable: 'Whisperio could not get back to the window you started in.',
    password: 'The cursor is in a password field.'
  }[problem]
  return `${why} Your text is on the clipboard${inHistory ? ' and in Recordings' : ''}.`
}
