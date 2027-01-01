import { loadSettings, areSettingsUnavailable } from './settingsManager'

interface LoginItemApp {
  setLoginItemSettings(settings: { openAtLogin: boolean; path: string }): void
  getLoginItemSettings(options: { path: string }): { openAtLogin?: boolean; executableWillLaunchAtLogin?: boolean }
}

/**
 * The start with the computer is registered, and the person (or the company) has switched it off in Windows itself: in the
 * Task Manager or under Startup apps. setLoginItemSettings would switch it on again without a word, because its `enabled`
 * is true unless told otherwise.
 */
export function switchedOffInWindows(app: LoginItemApp, platform: string, execPath: string): boolean {
  if (platform !== 'win32') return false
  try {
    const now = app.getLoginItemSettings({ path: execPath })
    return now.openAtLogin === true && now.executableWillLaunchAtLogin === false
  } catch {
    return false
  }
}

/**
 * Apply the launch-at-startup setting to the OS at boot. Skipped entirely
 * while settings.json is unreadable (locked): loadSettings() then returns
 * DEFAULTS, and acting on them would silently re-enable autostart the user
 * turned off. The same until the person has answered the question: an earlier
 * version may have set it, and only the person may change that now.
 * A switch that was turned off in Windows stays off as well.
 * Returns true when the OS setting was applied.
 */
export function applyLaunchAtStartup(app: LoginItemApp, isPackaged: boolean, execPath: string, platform: string = process.platform): boolean {
  if (!isPackaged) return false
  const settings = loadSettings()
  if (areSettingsUnavailable() || settings.settingsUnknown) {
    console.warn('[Whisperio] settings unavailable at startup; leaving launch-at-startup unchanged.')
    return false
  }
  if (!settings.startupAsked) return false
  if (settings.launchAtStartup && switchedOffInWindows(app, platform, execPath)) return false
  app.setLoginItemSettings({ openAtLogin: settings.launchAtStartup, path: execPath })
  return true
}

/** What Windows says about it, which a switch in Task Manager or a policy may have changed. Null when not known. */
export function startsWithSystem(
  app: { getLoginItemSettings(options: { path: string }): { executableWillLaunchAtLogin?: boolean } },
  isPackaged: boolean, platform: string, execPath: string
): boolean | null {
  if (!isPackaged || platform !== 'win32') return null
  try {
    return app.getLoginItemSettings({ path: execPath }).executableWillLaunchAtLogin ?? null
  } catch {
    return null
  }
}

interface FatalApp {
  exit(code?: number): void
}
interface FatalDialog {
  showErrorBox(title: string, content: string): void
}

/**
 * A startup failure leaves the process holding the single-instance lock with
 * no tray/hotkeys/window, so it must be fatal and visible: log the full error
 * (startup errors are code errors, not settings values), show a dialog, exit 1.
 */
export function handleStartupFailure(err: unknown, dialog: FatalDialog, app: FatalApp): void {
  console.error('[Whisperio] startup failed:', err instanceof Error ? (err.stack ?? err.message) : err)
  const short = err instanceof Error ? err.message : String(err)
  try {
    dialog.showErrorBox('Whisperio failed to start', short.slice(0, 300))
  } finally {
    app.exit(1)
  }
}
