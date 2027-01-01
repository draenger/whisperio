import { clipboard, systemPreferences, Notification, app } from 'electron'
import { execFile } from 'child_process'
import { loadSettings } from '../settingsManager'
import { nativeWindows } from './nativeWindows'
import { isOverlayHandle } from './overlayWindow'
import { putOnClipboard } from './putOnClipboard'
import { notPastedText, reachWindow, windowInFront, type PasteTarget } from './pasteTarget'
import {
  ClipboardRestoreCoordinator,
  setSharedCoordinator,
  DEFAULT_RESTORE_DELAY_MS,
  clampRestoreDelay,
  type ClipboardLike,
  type PasteHandle
} from './clipboardRestore'

// True only in unpackaged (development) builds; gates logging of dictated
// content so user speech never reaches production stdout. Guarded so it
// degrades to `false` (no content logging) if `app` is unavailable.
function isDev(): boolean {
  try {
    return !app.isPackaged
  } catch {
    return false
  }
}

function isWindows(): boolean {
  return process.platform === 'win32'
}

function isMac(): boolean {
  return process.platform === 'darwin'
}

// xdotool normally returns at once; never let a stuck X server block dictation.
const XDOTOOL_TIMEOUT_MS = 3000

/** Terminals where Ctrl+V is a control character and Ctrl+Shift+V pastes, by window class. */
const TERMINALS = [
  'gnome-terminal', 'gnome-terminal-server', 'kgx', 'org.gnome.console', 'org.gnome.ptyxis', 'konsole', 'org.kde.konsole', 'yakuake',
  'xfce4-terminal', 'mate-terminal', 'lxterminal', 'qterminal', 'io.elementary.terminal', 'deepin-terminal', 'tilix', 'terminator',
  'guake', 'tilda', 'kitty', 'alacritty', 'org.wezfurlong.wezterm', 'com.mitchellh.ghostty', 'st-256color'
]
/** These know only Shift+Insert, and it pastes the text that was selected last, not the clipboard. */
const OLD_TERMINALS = ['xterm', 'uxterm', 'urxvt', 'rxvt']

const askXdotool = (...args: string[]): Promise<string[]> =>
  new Promise((resolve) => {
    execFile('xdotool', args, { timeout: XDOTOOL_TIMEOUT_MS }, (err, stdout) => resolve(err ? [] : String(stdout).split(/\s+/)))
  })

/** Linux: the keys that paste in the window in front. Ctrl+V when xdotool cannot say. */
async function pasteKeys(): Promise<{ keys: string; byHand: string }> {
  // Not "getwindowclassname": the xdotool of Ubuntu 24.04 and Debian 12 does not know it.
  const [front] = await askXdotool('getactivewindow')
  const isOneOf = async (classes: string[]): Promise<boolean> =>
    !!front && (await askXdotool('search', '--class', `^(${classes.join('|').replace(/\./g, '\\.')})$`)).includes(front)
  if (await isOneOf(TERMINALS)) return { keys: 'ctrl+shift+v', byHand: 'Ctrl+Shift+V' }
  if (await isOneOf(OLD_TERMINALS)) return { keys: 'shift+Insert', byHand: 'Shift+Insert' }
  return { keys: 'ctrl+v', byHand: 'Ctrl+V' }
}

// Platform-specific keystroke simulation
// Resolves once the keystroke was sent; false means it could not be sent.
let sendKeystroke: (vk: 'paste' | 'enter') => boolean | Promise<boolean>

if (isWindows()) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi')
  const user32 = koffi.load('user32.dll')
  const keybd_event = user32.func(
    'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'
  )

  const VK_RETURN = 0x0d
  const VK_CONTROL = 0x11
  const VK_V = 0x56
  const KEYEVENTF_KEYUP = 0x0002

  sendKeystroke = (vk) => {
    if (vk === 'paste') {
      keybd_event(VK_CONTROL, 0, 0, 0)
      keybd_event(VK_V, 0, 0, 0)
      keybd_event(VK_V, 0, KEYEVENTF_KEYUP, 0)
      keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0)
    } else {
      keybd_event(VK_RETURN, 0, 0, 0)
      keybd_event(VK_RETURN, 0, KEYEVENTF_KEYUP, 0)
    }
    return true
  }
} else if (isMac()) {
  sendKeystroke = (vk) => {
    const script = vk === 'paste'
      ? 'tell application "System Events" to keystroke "v" using command down'
      : 'tell application "System Events" to key code 36'
    return new Promise<boolean>((resolve) => {
      execFile('osascript', ['-e', script], (err, _stdout, stderr) => {
        if (err || stderr) {
          console.error('[Whisperio] keystroke failed (Accessibility permission?):', stderr || err?.message)
        }
        resolve(!err)
      })
    })
  }
} else {
  // Linux — xdotool
  sendKeystroke = async (vk) => {
    const { keys, byHand } = vk === 'paste' ? await pasteKeys() : { keys: 'Return', byHand: '' }
    if (keys === 'shift+Insert') clipboard.writeText(clipboard.readText(), 'selection')
    return new Promise<boolean>((resolve) => {
      execFile('xdotool', ['key', keys], { timeout: XDOTOOL_TIMEOUT_MS }, (err) => {
        if (err) {
          const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
          console.error(`[Whisperio] xdotool failed: ${missing ? 'not installed' : err.message}`)
          if (vk === 'paste') {
            new Notification({
              title: 'Whisperio — text not pasted',
              body: missing
                ? `Your text is on the clipboard (press ${byHand}). To paste automatically, install xdotool.`
                : `Your text is on the clipboard (press ${byHand}).`
            }).show()
          }
        }
        resolve(!err)
      })
    })
  }
}

// macOS: synthesizing ⌘V via System Events requires Accessibility permission.
// Returns true if granted. With prompt=true the first call adds Whisperio to the
// Accessibility list and shows the system prompt.
export function ensureAccessibilityPermission(prompt = false): boolean {
  if (!isMac()) return true
  return systemPreferences.isTrustedAccessibilityClient(prompt)
}

/** The window the user is in now. Null where the system does not say (only Windows does). */
export function captureTargetWindow(): PasteTarget | null {
  try {
    return windowInFront(nativeWindows(), isOverlayHandle)
  } catch (err) {
    console.warn('[Whisperio] The window in front could not be read:', (err as Error)?.message)
    return null
  }
}

function staysInStartWindow(): boolean {
  try {
    return loadSettings().lockTargetWindow === true
  } catch {
    return false
  }
}

/** Puts a window in front again. False when it is gone or the system does not let us. */
export function goBackTo(target: PasteTarget): boolean {
  try {
    const native = nativeWindows()
    return !!native && native.pidOf(target.hwnd) === target.pid && native.focus(target.hwnd)
  } catch (err) {
    console.warn('[Whisperio] The window before the bar could not be reached:', (err as Error)?.message)
    return false
  }
}

/** The window that got the last text; Enter may only follow it there. */
let pastedInto = 0

export function restoreTargetWindow(): void {
  // No-op — focus was never stolen, nothing to restore.
}

function readRestoreSetting(): boolean {
  try {
    return loadSettings().restoreClipboard === true
  } catch {
    return false
  }
}

function readRestoreDelay(): number {
  try {
    return clampRestoreDelay(loadSettings().clipboardRestoreDelayMs)
  } catch {
    return DEFAULT_RESTORE_DELAY_MS
  }
}

const coordinator = new ClipboardRestoreCoordinator(
  clipboard as unknown as ClipboardLike,
  {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  }
)
setSharedCoordinator(coordinator)

/** Resolves to false when the text only reached the clipboard. */
export async function autoPaste(
  text: string,
  opts: {
    restoreClipboard?: boolean
    restoreDelayMs?: number
    /** The window the dictation started in (captureTargetWindow). */
    target?: PasteTarget | null
    /** Only there, whatever the settings say. Where the system does not name windows, the text goes to the clipboard. */
    onlyInTarget?: boolean
    /** Nothing is brought to the front: when the person is in another window by now, nothing is pasted. Nothing is said either: the text comes once more at the end. */
    stayInFront?: boolean
    /** Whether the text is in the history. Asked only when it was not pasted, for the message. */
    inHistory?: () => boolean
    /** True once the user has given this text up. */
    cancelled?: () => boolean
  } = {}
): Promise<boolean> {
  // Never log dictated content in production (privacy); log length only.
  if (isDev()) {
    console.log(`[Whisperio] autoPaste: "${text.substring(0, 80)}..."`)
  } else {
    console.log(`[Whisperio] autoPaste: ${text.length} chars`)
  }
  const restore = opts.restoreClipboard ?? readRestoreSetting()
  // Snapshot BEFORE overwriting the clipboard (reuses the original snapshot
  // if a previous paste's restore is still pending).
  const handle: PasteHandle | null = restore ? coordinator.begin(text) : null
  // Only Windows: elsewhere a window without the focus may not be allowed to read it back.
  if (!isWindows()) clipboard.writeText(text)
  else if (!(await putOnClipboard(clipboard, text))) {
    console.warn('[Whisperio] The clipboard is held by another program')
    if (handle) coordinator.cancel(handle)
    if (!opts.stayInFront) new Notification({
      title: 'Not pasted',
      body: `Another program is using the clipboard.${opts.inHistory?.() ? ' Your text is in Recordings.' : ' Please try again.'}`
    }).show()
    return false
  }

  // macOS: without Accessibility permission the ⌘V keystroke silently no-ops.
  // Leave the text on the clipboard and tell the user how to enable auto-paste.
  if (isMac() && !ensureAccessibilityPermission(true)) {
    console.warn('[Whisperio] No Accessibility permission — text left on clipboard, auto-paste skipped')
    if (handle) coordinator.cancel(handle)
    new Notification({
      title: 'Whisperio — enable auto-paste',
      body: 'Your text is on the clipboard (press ⌘V). To paste automatically, enable Whisperio in System Settings → Privacy & Security → Accessibility.'
    }).show()
    return false
  }

  // Wait for modifier keys from hotkey to release
  await new Promise((r) => setTimeout(r, 300))
  if (opts.cancelled?.()) {
    if (handle) coordinator.cancel(handle)
    return false
  }

  const native = nativeWindows()
  if (opts.stayInFront && (!native || native.getForeground() !== opts.target?.hwnd)) {
    if (handle) coordinator.cancel(handle)
    return false
  }
  if (!native && opts.onlyInTarget) {
    if (handle) coordinator.cancel(handle)
    new Notification({ title: 'Your text is ready', body: 'It is on the clipboard. Paste it where you want it.' }).show()
    return false
  }
  if (native) {
    let reached: Awaited<ReturnType<typeof reachWindow>>
    try {
      reached = await reachWindow(native, opts.onlyInTarget || staysInStartWindow() ? opts.target ?? null : undefined)
    } catch (err) {
      console.warn('[Whisperio] The target window could not be checked:', (err as Error)?.message)
      reached = { problem: 'unreachable' }
    }
    if ('problem' in reached) {
      // Better nowhere than in the wrong place.
      console.warn(`[Whisperio] Not pasted: ${reached.problem}`)
      if (handle) coordinator.cancel(handle)
      if (!opts.stayInFront) new Notification({ title: 'Not pasted', body: notPastedText(reached.problem, opts.inHistory?.() === true) }).show()
      return false
    }
    pastedInto = reached.hwnd
  }

  // await: resolves when osascript (macOS) or xdotool (Linux) finished.
  if (!(await sendKeystroke('paste'))) {
    // Nothing was pasted: keep the text on the clipboard so the user can paste it.
    if (handle) coordinator.cancel(handle)
    return false
  }

  if (handle) {
    // The target app reads the clipboard asynchronously after the keystroke;
    // restoring too early would make it paste the OLD content. Restore later,
    // only if the clipboard still holds exactly what we pasted.
    try {
      coordinator.schedule(handle, clampRestoreDelay(opts.restoreDelayMs ?? readRestoreDelay()), (status) =>
        console.log(`[Whisperio] clipboard restore: ${status}`)
      )
    } catch (err) {
      console.warn('[Whisperio] clipboard restore scheduling failed:', (err as Error)?.message)
    }
  }
  console.log('[Whisperio] autoPaste done')
  return true
}

/**
 * Press Enter in the window that has just got the text, and nowhere else. `onlyIn` also asks for the window
 * the dictation started in. False = not pressed.
 */
export function sendEnter(opts: { onlyIn?: PasteTarget | null } = {}): boolean {
  const native = nativeWindows()
  if (native && native.getForeground() !== pastedInto) return false
  if (opts.onlyIn && (!native || opts.onlyIn.hwnd !== pastedInto)) return false
  void sendKeystroke('enter')
  return true
}
