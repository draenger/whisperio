import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { launchApp, closeApp, openSettingsWindow, type LaunchedApp } from './helpers'

// The settings window can read the user's API keys over IPC, so a page that is
// not part of the app must never end up in it. Dropping an .html file on an
// Electron window navigates there, exactly like the location change below.

let launched: LaunchedApp
let dir: string

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'whisperio-foreign-'))
  launched = await launchApp({ settings: { openaiApiKey: 'not-a-real-key' } })
})
test.afterEach(async () => {
  await closeApp(launched)
  rmSync(dir, { recursive: true, force: true })
})

test('a local HTML file from outside the app cannot take over the settings window', async () => {
  const foreign = join(dir, 'foreign.html')
  writeFileSync(foreign, '<title>foreign</title>')
  const page = await openSettingsWindow(launched.app)
  const own = page.url()

  await page.evaluate((url) => { window.location.href = url }, pathToFileURL(foreign).href)
  await page.waitForTimeout(1000)

  expect(page.url()).toBe(own)
})

test('IPC refuses a page from outside the app even if it is loaded in our window', async () => {
  const foreign = join(dir, 'foreign.html')
  writeFileSync(foreign, '<title>foreign</title>')
  const page = await openSettingsWindow(launched.app)

  // loadFile() from the main process skips the navigation check on purpose here.
  await launched.app.evaluate(async ({ BrowserWindow }, file) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html'))
    await win!.loadFile(file)
  }, foreign)
  await page.waitForFunction(() => document.title === 'foreign')

  const outcome = await page.evaluate(() =>
    window.api.settings.load().then(() => 'settings returned', (err: Error) => err.message)
  )
  expect(outcome).toContain('untrusted sender')
})

test('every window runs sandboxed, isolated from Node and from the preload', async () => {
  await openSettingsWindow(launched.app)
  const prefs = await launched.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => {
      const p = (w.webContents as unknown as {
        getLastWebPreferences(): { sandbox?: boolean; contextIsolation?: boolean; nodeIntegration?: boolean }
      }).getLastWebPreferences()
      return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }
    })
  )
  expect(prefs.length).toBeGreaterThanOrEqual(2) // overlay + settings
  for (const p of prefs) {
    expect(p).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false })
  }
})

test('opening the settings window makes no network request and uses the bundled fonts', async () => {
  const requests: string[] = []
  launched.app.context().on('request', (r) => requests.push(r.url()))
  const page = await openSettingsWindow(launched.app)
  const loaded = await page.evaluate(async () => {
    const faces = await Promise.all(
      ['Space Grotesk', 'IBM Plex Sans', 'JetBrains Mono'].map((f) => document.fonts.load(`600 16px "${f}"`, 'Aą'))
    )
    return faces.map((f) => f.length > 0 && f.every((face) => face.status === 'loaded'))
  })
  expect(loaded).toEqual([true, true, true])
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:'))).toEqual([])
})
