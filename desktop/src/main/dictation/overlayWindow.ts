import { BrowserWindow, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'

const OVERLAY_WIDTH = 420
const OVERLAY_HEIGHT = 100

/** One overlay window per display, keyed by display ID */
const overlayWindows: Map<number, BrowserWindow> = new Map()
/** Track which windows have finished loading */
const overlayReadyState: Map<number, boolean> = new Map()
/** Promises that resolve when each window finishes loading */
const overlayReadyPromises: Map<number, Promise<void>> = new Map()
const overlayReadyResolvers: Map<number, () => void> = new Map()

/**
 * Returns the first active overlay window (for backwards compat with IPC).
 */
export function getOverlayWindow(): BrowserWindow | null {
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) return win
  }
  return null
}

/**
 * Send an IPC message to ALL overlay windows.
 */
export function broadcastToOverlays(channel: string, ...args: unknown[]): void {
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, ...args)
    }
  }
}

/** The one window that records. Kept until it closes, so Stop always reaches the window that started. */
let recorder: BrowserWindow | null = null
let onRecorderGone: (() => void) | null = null

/** Called when the recording window closes or crashes (its display was unplugged, for example). */
export function setRecorderGoneHandler(handler: () => void): void {
  onRecorderGone = handler
}

/**
 * Send an IPC message to only the recording overlay window (the first one).
 * Used for recording commands so only one window actually records audio.
 */
export function sendToPrimaryOverlay(channel: string, ...args: unknown[]): void {
  recordingWindow()?.webContents.send(channel, ...args)
}

function recordingWindow(): BrowserWindow | null {
  if (!recorder || recorder.isDestroyed()) recorder = getOverlayWindow()
  return recorder
}

/** True for the native handle of one of the bars. */
export function isOverlayHandle(hwnd: number): boolean {
  return [...overlayWindows.values()].some((w) => !w.isDestroyed() && w.getNativeWindowHandle().readUInt32LE(0) === hwnd >>> 0)
}

export function isRecorder(sender: Electron.WebContents): boolean {
  return recordingWindow()?.webContents === sender
}

/** The recording window does not answer. The next session gets a new one. */
export function replaceRecorder(): void {
  const win = recordingWindow()
  if (win && !win.isDestroyed()) win.destroy()
}

/**
 * Get or recreate all overlay windows, ensuring they're fully loaded.
 * Returns the first active window, or null if creation fails.
 */
export async function ensureOverlayReady(): Promise<BrowserWindow | null> {
  const displays = screen.getAllDisplays()
  const existingIds = new Set(overlayWindows.keys())
  const currentIds = new Set(displays.map((d) => d.id))

  // Create windows for any displays that don't have one yet
  for (const display of displays) {
    if (!existingIds.has(display.id) || overlayWindows.get(display.id)?.isDestroyed()) {
      console.log(`[Whisperio] Overlay window missing for display ${display.id} — creating`)
      createOverlayForDisplay(display)
    }
  }

  // Wait for all windows to finish loading
  const promises: Promise<void>[] = []
  for (const [id, ready] of overlayReadyState.entries()) {
    if (!ready && currentIds.has(id)) {
      const promise = overlayReadyPromises.get(id)
      if (promise) promises.push(promise)
    }
  }
  if (promises.length > 0) {
    console.log('[Whisperio] Waiting for overlay windows to finish loading...')
    await Promise.all(promises)
  }

  return getOverlayWindow()
}

/**
 * Create one overlay window for a specific display, positioned at bottom-center.
 */
function createOverlayForDisplay(display: Electron.Display): BrowserWindow {
  const existing = overlayWindows.get(display.id)
  if (existing && !existing.isDestroyed()) {
    return existing
  }

  const readyPromise = new Promise<void>((resolve) => {
    overlayReadyResolvers.set(display.id, resolve)
  })
  overlayReadyPromises.set(display.id, readyPromise)
  overlayReadyState.set(display.id, false)

  const win = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    // focusable must be true on Windows for getUserMedia to work
    focusable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      spellcheck: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The default, and it must stay: frames only while the bar can be seen are the proof that it is.
      backgroundThrottling: true
    }
  })

  // macOS: the overlay must float above EVERYTHING, including apps in native
  // fullscreen. A fullscreen app lives on its own Space, so a plain always-on-top
  // window stays behind on the original Space and becomes invisible. The fix is to
  // mark the window visible on all Spaces *including* fullscreen, paired with a
  // high window level. showInactive() (used below) avoids stealing focus / Space.
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.setAlwaysOnTop(true, 'screen-saver')
  }

  // Position at bottom-center of this display's work area
  positionOverlayOnDisplay(win, display)

  const url = is.dev && process.env['ELECTRON_RENDERER_URL']
    ? `${process.env['ELECTRON_RENDERER_URL']}/dictation/overlay.html`
    : null
  const filePath = join(__dirname, '../renderer/dictation/overlay.html')

  if (url) {
    console.log(`[Whisperio] Loading overlay for display ${display.id} from URL: ${url}`)
    win.loadURL(url).catch((err) => {
      console.error(`[Whisperio] Failed to load overlay URL for display ${display.id}:`, err)
    })
  } else {
    console.log(`[Whisperio] Loading overlay for display ${display.id} from file: ${filePath}`)
    win.loadFile(filePath).catch((err) => {
      console.error(`[Whisperio] Failed to load overlay file for display ${display.id}:`, err)
    })
  }

  win.webContents.on('did-finish-load', () => {
    overlayReadyState.set(display.id, true)
    console.log(`[Whisperio] Overlay window for display ${display.id} loaded successfully`)
    const resolve = overlayReadyResolvers.get(display.id)
    if (resolve) {
      resolve()
      overlayReadyResolvers.delete(display.id)
    }
  })

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    overlayReadyState.set(display.id, false)
    console.error(
      `[Whisperio] Overlay for display ${display.id} failed to load: ${errorCode} ${errorDescription}`
    )
  })

  // A crashed page cannot record or show anything: drop the window, the next session makes a new one.
  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed()) win.destroy()
  })

  win.on('closed', () => {
    if (overlayWindows.get(display.id) === win) {
      overlayWindows.delete(display.id)
      overlayReadyState.delete(display.id)
      overlayReadyPromises.delete(display.id)
      overlayReadyResolvers.delete(display.id)
    }
    if (win === recorder) {
      recorder = null
      onRecorderGone?.()
    }
  })

  overlayWindows.set(display.id, win)
  return win
}

/**
 * Position the overlay at the bottom-center of the given display's work area.
 */
function positionOverlayOnDisplay(win: BrowserWindow, display: Electron.Display): void {
  const { x: wx, y: wy, width, height } = display.workArea
  const x = Math.round(wx + (width - OVERLAY_WIDTH) / 2)
  const y = wy + height - 140
  // With the size: a window that moves to a display with another scale can keep the wrong one.
  win.setBounds({ x, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT })
}

/**
 * Create overlay windows for ALL displays.
 */
export function createOverlayWindow(): void {
  const displays = screen.getAllDisplays()
  for (const display of displays) {
    createOverlayForDisplay(display)
  }

  // Dynamically add/remove overlays when displays change
  screen.on('display-added', (_event, newDisplay) => {
    console.log(`[Whisperio] Display added: ${newDisplay.id} — creating overlay`)
    createOverlayForDisplay(newDisplay)
  })

  screen.on('display-removed', (_event, oldDisplay) => {
    console.log(`[Whisperio] Display removed: ${oldDisplay.id} — destroying overlay`)
    const win = overlayWindows.get(oldDisplay.id)
    if (win && !win.isDestroyed()) {
      win.close()
    }
    overlayWindows.delete(oldDisplay.id)
    overlayReadyState.delete(oldDisplay.id)
    overlayReadyPromises.delete(oldDisplay.id)
    overlayReadyResolvers.delete(oldDisplay.id)
  })
}

export function showOverlay(): void {
  for (const [displayId, win] of overlayWindows.entries()) {
    if (win.isDestroyed()) continue
    // Reposition to the correct display (in case work area changed)
    const display = screen.getAllDisplays().find((d) => d.id === displayId)
    if (display) {
      positionOverlayOnDisplay(win, display)
    }
    // showInactive keeps focus on the user's window.
    // setAlwaysOnTop with 'screen-saver' level ensures the overlay is visible
    // above everything. moveTop forces a repaint on Windows.
    win.showInactive()
    win.setAlwaysOnTop(true, 'screen-saver')
    // macOS: re-assert fullscreen visibility every show — if the window was ever
    // recreated or the level reset, this keeps it above maximized/fullscreen apps.
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    win.moveTop()
  }
}

/** Gives the keyboard to the bar on the display where the person is working, and tells its page. */
export function focusOverlay(channel: string): void {
  const here = overlayWindows.get(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id)
  const win = here && !here.isDestroyed() ? here : getOverlayWindow()
  if (!win) return
  win.show()
  win.focus()
  win.webContents.send(channel)
}

/** The system gives the keyboard to the window behind a window that is hidden. */
export function unfocusOverlay(): void {
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed() && win.isFocused()) win.hide()
  }
}

export function hideOverlay(): void {
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) {
      win.hide()
    }
  }
}

export function destroyOverlay(): void {
  onRecorderGone = null // quitting: what was recorded is on disk and is picked up at the next start
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) {
      win.close()
    }
  }
  overlayWindows.clear()
  overlayReadyState.clear()
  overlayReadyPromises.clear()
  overlayReadyResolvers.clear()
}
