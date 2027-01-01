import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Launch the desktop/ package dir, not out/main/index.js directly: Electron then
// reads package.json ("main" -> out/main/index.js, the electron-vite build) and
// app.getVersion() is the real version. Launched with the bare script path,
// Electron 42.11.18 reports version "0.0", electron-updater throws on it, and
// startup failure shows a modal error box that hangs xvfb CI forever.
// `test:e2e` rebuilds before running; `test:e2e:fast` assumes a build exists.
const MAIN_ENTRY = join(__dirname, '..')

const LAUNCH_TIMEOUT_MS = 45_000
const OPEN_WINDOW_TIMEOUT_MS = 20_000
const CLOSE_TIMEOUT_MS = 10_000

/** Last chunks of each launched app's main-process stdout/stderr (diagnostics only). */
const mainLogs = new WeakMap<ElectronApplication, string[]>()

/**
 * Minimal shape of the settings.json fields these specs care about seeding.
 * Deliberately NOT imported from src/main/settingsManager.ts — that module
 * does `import { app } from 'electron'` at the top, which can't be required
 * from Playwright's plain-node test process (no Electron main-process context
 * here). Same "own local copy" pattern the renderer/preload code already uses
 * for this settings shape (see CleanupPanel.tsx's KONTRAKT note). Any field
 * left unset here falls back to settingsManager's DEFAULT_SETTINGS, since
 * loadSettings() merges `{ ...DEFAULT_SETTINGS, ...parsed }`.
 */
export type SeedSettings = Record<string, unknown>

/** Minimal shape of a recordingStore.ts RecordingEntry, for seeding index.json. */
export interface SeedRecording {
  id: string
  filename: string
  filepath: string
  timestamp: number
  duration: number
  status: 'completed' | 'failed' | 'pending'
  provider: string
  transcription?: string
  error?: string
  size: number
}

/** Minimal shape of usageTracker.ts's on-disk usage.json (providerId -> "YYYY-MM" -> bucket). */
export type SeedUsage = Record<string, Record<string, {
  requests: number
  inputTokens: number
  outputTokens: number
  audioSeconds: number
  estimatedCostUsd: number
  credits: number
}>>

export interface LaunchedApp {
  app: ElectronApplication
  userDataDir: string
}

/**
 * Write settings.json / recordings/index.json / usage.json into a fresh temp
 * userData dir BEFORE the app ever starts, so first read (loadSettings/
 * getRecordings/getUsage) already sees the seeded state — no IPC round-trip
 * needed to arrange fixture data. Mirrors the on-disk shapes
 * settingsManager.ts / recordingStore.ts / usageTracker.ts write themselves
 * (plain JSON, no envelope).
 */
function seedUserDataDir(
  dir: string,
  opts: { settings?: SeedSettings; recordings?: SeedRecording[]; usage?: SeedUsage }
): void {
  if (opts.settings) {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(opts.settings, null, 2), 'utf-8')
  }
  if (opts.recordings) {
    const recordingsDir = join(dir, 'recordings')
    mkdirSync(recordingsDir, { recursive: true })
    writeFileSync(
      join(recordingsDir, 'index.json'),
      JSON.stringify({ recordings: opts.recordings }, null, 2),
      'utf-8'
    )
  }
  if (opts.usage) {
    writeFileSync(join(dir, 'usage.json'), JSON.stringify(opts.usage, null, 2), 'utf-8')
  }
}

/**
 * Launch the real built app (out/main/index.js) with a disposable temp
 * userData dir (via WHISPERIO_USER_DATA_DIR — see src/main/index.ts), so
 * these click-tests can never read or clobber a real developer's
 * settings/recordings/usage. Each call gets its own directory: tests never
 * share app state, and can run serially without interfering with each other.
 */
export async function launchApp(opts: {
  settings?: SeedSettings
  recordings?: SeedRecording[]
  usage?: SeedUsage
  /** Extra Chromium/Electron command-line switches. */
  args?: string[]
  /** Start again on the profile of an earlier launch instead of a new one. */
  userDataDir?: string
  /** Extra environment, for example another DISPLAY. */
  env?: Record<string, string>
} = {}): Promise<LaunchedApp> {
  const userDataDir = opts.userDataDir ?? mkdtempSync(join(tmpdir(), 'whisperio-e2e-'))
  seedUserDataDir(userDataDir, opts)

  const app = await electron.launch({
    args: [...(opts.args ?? []), MAIN_ENTRY],
    env: {
      ...process.env,
      ...opts.env,
      WHISPERIO_USER_DATA_DIR: userDataDir
    },
    timeout: LAUNCH_TIMEOUT_MS
  })

  // Keep the main process's own log: when a launch hangs on CI it is the only
  // evidence of how far startup got. Printed by openSettingsWindow on failure.
  const log: string[] = []
  const keep = (chunk: Buffer): void => {
    log.push(chunk.toString('utf-8'))
    if (log.length > 200) log.shift()
  }
  app.process().stdout?.on('data', keep)
  app.process().stderr?.on('data', keep)
  mainLogs.set(app, log)

  // The 'activate' handler only works after 'ready' (BrowserWindow cannot be
  // created earlier). A cold first launch under xvfb can take several seconds,
  // so never emit before the app reports ready.
  await app.evaluate(({ app: a }) => a.whenReady())
  pids.set(app, await app.evaluate(() => process.pid))

  return { app, userDataDir }
}

/** On Windows Playwright starts Electron through a shell, so app.process() is not the app itself. */
const pids = new WeakMap<ElectronApplication, number>()

/** Ends the app the hard way, as a crash or the Task Manager does, and waits until it is gone. */
export async function killApp(app: ElectronApplication): Promise<void> {
  const shell = app.process()
  const gone = shell.exitCode !== null || shell.signalCode !== null ? Promise.resolve() : new Promise((r) => shell.once('exit', r))
  process.kill(pids.get(app)!, 'SIGKILL')
  await gone
}

/** Closes the app and deletes its temp userData dir. Never throws — a failed
 * teardown must not mask the real test failure/success. */
export async function closeApp({ app, userDataDir }: LaunchedApp): Promise<void> {
  // app.close() waits for the process to exit; a wedged main process used to
  // hang here until Playwright's 30 s worker-teardown timeout. Bound it, then
  // kill only this test's own Electron process.
  const closed = await Promise.race([
    app.close().then(() => true, () => false),
    new Promise<boolean>((r) => setTimeout(() => r(false), CLOSE_TIMEOUT_MS))
  ])
  if (!closed) {
    try { await killApp(app) } catch { /* already gone */ }
  }
  mainLogs.delete(app)
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/** The window with the recording bar. On a fresh profile the settings open as well, and either window can be the first. */
export async function overlayPage(electronApp: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + OPEN_WINDOW_TIMEOUT_MS
  for (;;) {
    const page = electronApp.windows().find((w) => !w.isClosed() && w.url().includes('overlay'))
    if (page) return page
    if (Date.now() > deadline) throw new Error('The window with the recording bar did not open')
    await new Promise((r) => setTimeout(r, 50))
  }
}

/**
 * Opens (or focuses, if already open) the Settings window — the same path
 * the real app uses on macOS Dock-click / second-instance-launch (see
 * src/main/index.ts's `app.on('activate', ...)` and `'second-instance'`
 * handlers, both of which call `openSettingsWindow()`). The app is tray-based
 * with no persistent main window, so emitting 'activate' on the main-process
 * `app` object is the supported way to reach it headlessly, without needing
 * to simulate an actual tray-icon click (Electron doesn't expose one).
 */
export async function openSettingsWindow(electronApp: ElectronApplication): Promise<Page> {
  const find = (): Page | undefined =>
    electronApp.windows().find((w) => !w.isClosed() && w.url().includes('settings.html'))

  // Poll windows() instead of waitForEvent('window'): the first 'window' event
  // is not necessarily the Settings window (or it can fire before we listen),
  // and a lost event used to cost the whole 30 s test timeout.
  await electronApp.evaluate(({ app }) => { app.emit('activate') })
  const deadline = Date.now() + OPEN_WINDOW_TIMEOUT_MS
  let page = find()
  let lastEmit = Date.now()
  while (!page && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
    page = find()
    if (!page && Date.now() - lastEmit > 3000) {
      // openSettingsWindow() is idempotent (focuses an existing window), so a
      // repeat activate is safe if the first one raced app startup.
      await electronApp.evaluate(({ app }) => { app.emit('activate') })
      lastEmit = Date.now()
    }
  }
  if (!page) {
    const urls = electronApp.windows().map((w) => w.url())
    const tail = (mainLogs.get(electronApp) ?? []).join('').slice(-4000)
    throw new Error(
      `Settings window never opened within ${OPEN_WINDOW_TIMEOUT_MS} ms. ` +
        `Open windows: ${JSON.stringify(urls)}
--- main process log (tail) ---
${tail}`
    )
  }
  await page.waitForLoadState('domcontentloaded')
  // window.api (the contextBridge surface) is attached by the preload script
  // at document-start — by domcontentloaded it's guaranteed present, but wait
  // explicitly so a slow-starting renderer never races the first `page.evaluate`.
  await page.waitForFunction(() => typeof (window as unknown as { api?: unknown }).api !== 'undefined')
  return page
}

/** Clicks a sidebar nav tab in the Settings window by its visible label
 * (e.g. 'Providers', 'Recordings', 'Usage') and waits for the click to land. */
export async function openTab(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).click()
}
