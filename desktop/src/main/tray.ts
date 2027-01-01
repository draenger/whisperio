import { Tray, Menu, nativeImage, app, BrowserWindow } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { openSettingsWindow } from './settingsWindow'
import { loadSettings, saveSettings } from './settingsManager'
import { buildTrayMenuTemplate } from './trayMenu'
import { getActiveHotkey, getActiveSendHotkey } from './dictation/hotkeyManager'

let tray: Tray | null = null
let updateReadyVersion: string | null = null
let stopRecording: (() => void) | null = null
let onInstallUpdate: (() => void) | null = null

function getIconPath(): string {
  // The tray uses the ghost on a transparent background (the app tile is too heavy at 16 px).
  // Only Windows reads .ico files. On macOS and Linux they come out empty, so use the PNG there.
  const name = stopRecording ? 'tray-recording' : 'tray'
  const file = process.platform === 'win32' ? `${name}.ico` : `${name}.png`
  if (is.dev) {
    return join(__dirname, '../../icons', file)
  }
  return join(process.resourcesPath, 'icons', file)
}

function getTrayIcon(): Electron.NativeImage {
  const icon = nativeImage.createFromPath(getIconPath())
  // The PNG is full-size; the menu bar and the Linux panel need a small icon.
  if (process.platform !== 'win32' && !icon.isEmpty()) {
    const size = process.platform === 'darwin' ? 18 : 32
    return icon.resize({ width: size, height: size })
  }
  return icon
}

export function showTrayBalloon(title: string, content: string): void {
  if (!tray || tray.isDestroyed()) return
  tray.displayBalloon({ title, content, noSound: true })
}

export function createTray(): Tray {
  const icon = getTrayIcon()
  tray = new Tray(icon)

  const hotkey = getActiveHotkey()
  tray.setToolTip(tooltip())

  rebuildMenu()
  tray.on('click', () => openSettingsWindow())

  // Show balloon notification so user knows which hotkey to press
  if (hotkey) {
    tray.displayBalloon({
      title: 'Whisperio',
      content: `Press ${hotkey} to start dictating.`,
      icon,
      noSound: true
    })
  } else {
    tray.displayBalloon({
      title: 'Whisperio',
      content: 'No hotkey could be registered. Close apps that may block Ctrl+Shift+Space.',
      icon,
      noSound: false
    })
  }

  return tray
}

function tooltip(): string {
  if (stopRecording) return 'Whisperio is recording'
  const hotkey = getActiveHotkey()
  const sendHotkey = getActiveSendHotkey()
  const text = hotkey ? `Whisperio — press ${hotkey} to dictate` : 'Whisperio — no hotkey registered!'
  return sendHotkey ? `${text} | ${sendHotkey} to dictate & send` : text
}

/** Icon, tooltip and "Stop recording" in the menu for as long as a microphone is open. Null = closed. */
export function setTrayRecording(onStop: (() => void) | null): void {
  stopRecording = onStop
  if (!tray || tray.isDestroyed()) return
  tray.setImage(getTrayIcon())
  tray.setToolTip(tooltip())
  rebuildMenu()
}

export function rebuildMenu(): void {
  if (!tray || tray.isDestroyed()) return
  const items = buildTrayMenuTemplate({
    platform: process.platform,
    hotkeyMode: loadSettings().hotkeyMode,
    updateReadyVersion,
    onInstallUpdate: () => onInstallUpdate?.(),
    onOpenSettings: () => openSettingsWindow(),
    onOpenRecordings: () => openSettingsWindow('recordings'),
    onSetHotkeyMode: (mode) => {
      // hotkeyManager reads hotkeyMode live on each press, so no re-register is needed.
      saveSettings({ hotkeyMode: mode })
      rebuildMenu()
      // An open Settings window saves everything it shows, so it has to show the new choice.
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('settings:hotkey-mode', mode)
    },
    onQuit: () => app.quit(),
    onStopRecording: stopRecording
  })
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

/** Called by the auto-updater when a downloaded update is ready to install. */
export function setUpdateReady(version: string, onInstall: () => void): void {
  updateReadyVersion = version
  onInstallUpdate = onInstall
  rebuildMenu()
}

export function destroyTray(): void {
  if (tray) {
    tray.destroy()
    tray = null
  }
}
