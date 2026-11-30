import { clipboard, systemPreferences, Notification, app } from 'electron'
import { execFile } from 'child_process'
import { loadSettings, saveSettings } from '../settingsManager'
import { createPinnedWindowController } from './pinnedWindow'
import { createTargetWindowController, createWindowsNative, createFocusKeeper } from './targetWindow'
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

// Platform-specific keystroke simulation
// Returns a promise on macOS (osascript is async) so callers can await completion.
let sendKeystroke: (vk: 'paste' | 'enter') => void | Promise<void>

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
  }
} else if (isMac()) {
  sendKeystroke = (vk) => {
    const script = vk === 'paste'
      ? 'tell application "System Events" to keystroke "v" using command down'
      : 'tell application "System Events" to key code 36'
    return new Promise<void>((resolve) => {
      execFile('osascript', ['-e', script], (err, _stdout, stderr) => {
        if (err || stderr) {
          console.error('[Whisperio] keystroke failed (Accessibility permission?):', stderr || err?.message)
        }
        resolve()
      })
    })
  }
} else {
  // Linux — xdotool
  sendKeystroke = (vk) => {
    const key = vk === 'paste' ? 'ctrl+v' : 'Return'
    execFile('xdotool', ['key', key])
  }
}

// macOS: synthesizing ⌘V via System Events requires Accessibility permission.
// Returns true if granted. With prompt=true the first call adds Whisperio to the
// Accessibility list and shows the system prompt.
export function ensureAccessibilityPermission(prompt = false): boolean {
  if (!isMac()) return true
  return systemPreferences.isTrustedAccessibilityClient(prompt)
}

function readLockSetting(): boolean {
  try {
    return loadSettings().lockTargetWindow === true
  } catch {
    return false
  }
}

// Windows-only target-window lock (no-op elsewhere / when the setting is off).
// Overlay uses showInactive(), so without the lock focus is never stolen.
const nativeWindows = createWindowsNative()

/** Windows: hands focus back after a click on the overlay buttons. */
export const focusKeeper = createFocusKeeper(nativeWindows)

const pinnedListeners = new Set<() => void>()
/** Notifies the tray and the settings window when the pin changes. */
export function onPinnedWindowChanged(listener: () => void): void {
  pinnedListeners.add(listener)
}

/** Pinned window (Windows only): overrides the paste destination of dictation. */
export const pinnedWindow = createPinnedWindowController(
  nativeWindows,
  {
    get: () => {
      try {
        return loadSettings().pinnedWindow ?? null
      } catch {
        return null
      }
    },
    set: (pin) => {
      try {
        saveSettings({ pinnedWindow: pin })
      } catch (err) {
        console.warn('[Whisperio] could not persist the pinned window:', (err as Error)?.message)
      }
    }
  },
  () => pinnedListeners.forEach((l) => l())
)

const targetWindow = createTargetWindowController(nativeWindows, {
  isEnabled: readLockSetting,
  onMissing: () => {
    new Notification({
      title: 'Whisperio',
      body: 'The locked window is no longer available — pasting into the current window.'
    }).show()
  }
})

export function captureTargetWindow(): void {
  targetWindow.capture()
}

export function restoreTargetWindow(): void {
  targetWindow.restore()
}

/** The pinned window could not receive the text: keep it on the clipboard and say so. */
export function reportPinnedBlocked(text: string): void {
  clipboard.writeText(text)
  new Notification({
    title: 'Whisperio — pinned window unavailable',
    body: 'Nothing was pasted. Your text is on the clipboard; pin the window again or unpin it.'
  }).show()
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

export async function autoPaste(
  text: string,
  opts: {
    restoreClipboard?: boolean
    restoreDelayMs?: number
    /** Checked right before the keystroke; false = leave the text on the clipboard. */
    canType?: () => boolean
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

  if (opts.canType && !opts.canType()) {
    if (handle) coordinator.cancel(handle)
    return false
  }

  // await: on macOS this resolves when osascript finished (a no-op on Windows/Linux).
  await sendKeystroke('paste')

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
  sendKeystroke('enter')
}
