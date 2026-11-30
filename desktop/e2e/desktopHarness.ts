/**
 * Real-desktop e2e plumbing (Windows): a mock STT server, a foreign target
 * window, and OS-level input (global hotkeys and mouse clicks the way a person
 * produces them). These specs move focus and send real input, so they only run
 * with WHISPERIO_E2E_DESKTOP=1.
 */
import { expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { createServer, type Server } from 'http'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

export const desktopE2eEnabled =
  process.platform === 'win32' && process.env['WHISPERIO_E2E_DESKTOP'] === '1'

/** Fake microphone: Chromium synthesises a tone, no real audio is captured. */
export const FAKE_MIC_ARGS = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']

export interface MockStt {
  url: string
  /** Number of transcription requests received. */
  requests: () => number
  /** Text returned by the next requests ('' = nothing to paste). */
  setText: (text: string) => void
  close: () => Promise<void>
}

export async function startMockStt(initial = ''): Promise<MockStt> {
  let text = initial
  let count = 0
  const server: Server = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      count++
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests: () => count,
    setText: (t) => { text = t },
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

/** Settings that route dictation to the mock server. */
export function sttSettings(mock: MockStt): Record<string, unknown> {
  return {
    sttProvider: 'selfhosted',
    providerChain: ['selfhosted'],
    openaiBaseUrl: mock.url,
    saveRecordings: false,
    checkForUpdates: false,
    launchAtStartup: false,
    commandHotkey: ''
  }
}

/** Send a --toggle/--start/... command the way a second instance does. */
export async function cli(app: ElectronApplication, flag: string): Promise<void> {
  await app.evaluate(({ app: a }, f) => { a.emit('second-instance', {}, ['whisperio', f]) }, flag)
}

export async function overlayPage(app: ElectronApplication): Promise<Page> {
  // The first overlay window created is the one that records and the one tests drive.
  await expect
    .poll(() => app.windows().filter((w) => w.url().includes('overlay.html')).length)
    .toBeGreaterThan(0)
  return app.windows().find((w) => w.url().includes('overlay.html'))!
}

export interface Target {
  app: ElectronApplication
  page: Page
  hwnd: number
  value: () => Promise<string>
  enters: () => Promise<number>
  close: () => Promise<void>
}

export async function launchTarget(title = 'Whisperio E2E Target'): Promise<Target> {
  const dir = mkdtempSync(join(tmpdir(), 'whisperio-e2e-target-'))
  const app = await electron.launch({
    args: [join(__dirname, 'fixtures', 'target-window', 'main.js')],
    env: { ...process.env, TARGET_USER_DATA_DIR: dir, TARGET_TITLE: title }
  })
  const page = await app.firstWindow()
  await page.waitForSelector('#t')
  const hwnd = await app.evaluate(({ BrowserWindow }) =>
    Number(BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigInt64LE(0))
  )
  return {
    app,
    page,
    hwnd,
    value: () => page.inputValue('#t'),
    enters: () => page.evaluate(() => (window as unknown as { enters: number }).enters),
    close: async () => {
      await app.close().catch(() => {})
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }
}

function loadWin32() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi')
  const user32 = koffi.load('user32.dll')
  const api = {
    SetProcessDPIAware: user32.func('int __stdcall SetProcessDPIAware()'),
    GetForegroundWindow: user32.func('intptr_t __stdcall GetForegroundWindow()'),
    SetCursorPos: user32.func('int __stdcall SetCursorPos(int x, int y)'),
    mouse_event: user32.func(
      'void __stdcall mouse_event(uint32_t flags, uint32_t dx, uint32_t dy, uint32_t data, uintptr_t extra)'
    ),
    keybd_event: user32.func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)')
  }
  api.SetProcessDPIAware()
  return api
}

let win32: ReturnType<typeof loadWin32> | null = null
const os = (): ReturnType<typeof loadWin32> => (win32 ??= loadWin32())

export const VK = { CONTROL: 0x11, SHIFT: 0x10, SPACE: 0x20, ESCAPE: 0x1b, MEDIA_STOP: 0xb2 }

export function foreground(): number {
  return Number(os().GetForegroundWindow())
}

/** Press a key combination through the OS, so RegisterHotKey shortcuts fire. */
export function pressKeys(...vks: number[]): void {
  for (const vk of vks) os().keybd_event(vk, 0, 0, 0)
  for (const vk of [...vks].reverse()) os().keybd_event(vk, 0, 2, 0)
}

export function clickScreen(x: number, y: number): void {
  os().SetCursorPos(Math.round(x), Math.round(y))
  os().mouse_event(0x0002, 0, 0, 0, 0)
  os().mouse_event(0x0004, 0, 0, 0, 0)
}

/** A real mouse click on an element of a Whisperio window. */
export async function realClick(app: ElectronApplication, page: Page, selector: string): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!
  const handle = await app.browserWindow(page)
  const point = await handle.evaluate(
    (win, p) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { screen } = process.mainModule!.require('electron')
      const b = win.getContentBounds()
      return screen.dipToScreenPoint({ x: Math.round(b.x + p.x), y: Math.round(b.y + p.y) })
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  )
  clickScreen(point.x, point.y)
}

/** Click into the target window like a user would, and wait until it has focus. */
export async function focusTarget(target: Target): Promise<void> {
  await target.app.evaluate(({ BrowserWindow, app }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setAlwaysOnTop(true)
    w.show()
    app.focus({ steal: true })
  })
  const point = await target.app.evaluate(({ BrowserWindow, screen }) => {
    const b = BrowserWindow.getAllWindows()[0].getContentBounds()
    return screen.dipToScreenPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 3) })
  })
  // A single click is occasionally lost right after another test window closed, so
  // click again for as long as the target is not in the foreground.
  await expect
    .poll(
      () => {
        if (foreground() !== target.hwnd) clickScreen(point.x, point.y)
        return foreground()
      },
      { intervals: [100, 500, 1000] }
    )
    .toBe(target.hwnd)
  await target.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false))
}
