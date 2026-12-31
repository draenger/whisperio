import { clipboard, systemPreferences, Notification, app } from 'electron'
import { execFile } from 'child_process'
import { loadSettings } from '../settingsManager'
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
  sendKeystroke = (vk) => {
    const key = vk === 'paste' ? 'ctrl+v' : 'Return'
    return new Promise<boolean>((resolve) => {
      execFile('xdotool', ['key', key], { timeout: XDOTOOL_TIMEOUT_MS }, (err) => {
        if (err) {
          const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
          console.error(`[Whisperio] xdotool failed: ${missing ? 'not installed' : err.message}`)
          if (vk === 'paste') {
            new Notification({
              title: 'Whisperio — text not pasted',
              body: missing
                ? 'Your text is on the clipboard (press Ctrl+V). To paste automatically, install xdotool.'
                : 'Your text is on the clipboard (press Ctrl+V).'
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

export function captureTargetWindow(): void {
  // No-op — overlay uses showInactive() so the user's window keeps focus.
}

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
  opts: { restoreClipboard?: boolean; restoreDelayMs?: number } = {}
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
  clipboard.writeText(text)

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

export function sendEnter(): void {
  void sendKeystroke('enter')
}
