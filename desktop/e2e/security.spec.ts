import { test, expect } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { launchApp, closeApp, openSettingsWindow, type LaunchedApp } from './helpers'

// The settings window can change the user's API keys over IPC, so a page that is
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

test('a stored API key never comes to a window, and stays when something else is saved', async () => {
  const page = await openSettingsWindow(launched.app)
  const seen = await page.evaluate(async () => {
    const before = await window.api.settings.load()
    const saved = await window.api.settings.save({ ...before, recordingSounds: false })
    const after = await window.api.settings.load()
    return { all: JSON.stringify([before, saved, after]), key: after.openaiApiKey }
  })
  expect(seen.all).not.toContain('not-a-real-key')
  expect(seen.key).toContain('saved:openaiApiKey')
  const fields = await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|'))
  expect(fields).not.toContain('not-a-real-key')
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

test('what a provider answers does not stay on disk', async () => {
  // Chromium keeps answers in a cache of its own. AssemblyAI returns the transcript in one that it would keep.
  const MARK = 'answer-that-must-not-stay'
  let asked = 0
  const server = createServer((_req, res) => {
    asked++
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data: [], text: MARK }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const l = await launchApp({
    settings: { aiProvider: 'local', aiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    recordings: [{ id: 'r1', filename: 'r1.webm', filepath: 'r1.webm', timestamp: 1, duration: 1, status: 'completed', provider: 'openai', transcription: 'hello', size: 1 }]
  })
  try {
    const page = await openSettingsWindow(l.app)
    await page.evaluate(() => window.api.recordings.cleanup('r1', { mode: 'full' }))
    expect(asked).toBeGreaterThan(0)
    await page.waitForTimeout(1000) // the cache is written a moment later
    await l.app.close() // Windows does not let anybody read the files of Chromium while it runs
    const files = readdirSync(l.userDataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
    expect(files.filter((f) => readFileSync(f).includes(MARK))).toEqual([])
  } finally {
    await closeApp(l)
    await new Promise((r) => server.close(r))
  }
})
