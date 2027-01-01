import { test, expect } from '@playwright/test'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import type { Page } from 'playwright'
import { launchApp, closeApp, openSettingsWindow, overlayPage, type LaunchedApp } from './helpers'

// A spoken command in the real app, with a speech and an AI server on localhost that answer only when told to.
// However far it is, Cancel and Escape end it, and the clipboard keeps what the user had on it.

const HOTKEY = 'Ctrl+Shift+F8'
let l: LaunchedApp
let server: Server
let waiting: Partial<Record<'speech' | 'ai', ServerResponse>> = {}

test.beforeEach(async () => {
  waiting = {}
  server = createServer((req, res) => {
    let hasFile = false
    req.on('data', (c: Buffer) => { hasFile ||= c.includes('filename=') })
    req.on('end', () => {
      // Settings asks the server whether it works, without a file.
      if (req.url?.includes('/audio/transcriptions') && !hasFile) res.writeHead(400).end('{}')
      else if (req.url?.includes('/audio/transcriptions')) waiting.speech = res
      else if (req.url?.includes('/chat/completions')) waiting.ai = res
      else res.end('{"data":[]}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  l = await launchApp({
    args: ['--use-fake-device-for-media-stream'],
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: url, aiProvider: 'local', aiBaseUrl: url, commandHotkey: HOTKEY }
  })
  await l.app.evaluate(({ clipboard }) => clipboard.writeText('my own text'))
})
test.afterEach(async () => {
  await closeApp(l)
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

const answer = (who: 'speech' | 'ai', body: object): void => {
  waiting[who]!.setHeader('Content-Type', 'application/json')
  waiting[who]!.end(JSON.stringify(body))
  delete waiting[who]
}
const clipboardText = (): Promise<string> => l.app.evaluate(({ clipboard }) => clipboard.readText())
const escapeIsOurs = (): Promise<boolean> => l.app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Escape'))
const barIsVisible = (): Promise<boolean> =>
  l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('overlay') && w.isVisible()))

/** Playwright cannot press a global hotkey, so the app's own functions are noted down when it registers them, and called. */
async function watchHotkeys(): Promise<void> {
  await l.app.evaluate(({ globalShortcut }) => {
    const keys: Record<string, () => void> = {}
    ;(globalThis as unknown as { __keys: typeof keys }).__keys = keys
    const register = globalShortcut.register.bind(globalShortcut)
    globalShortcut.register = (key, run) => { keys[key] = run; return register(key, run) }
  })
  const settings = await openSettingsWindow(l.app)
  await settings.evaluate(async () => { await window.api.settings.pauseHotkeys(); await window.api.settings.resumeHotkeys() })
  await settings.close()
}
const press = (key: string): Promise<void> =>
  l.app.evaluate(({ globalShortcut }, k) => {
    if (!globalShortcut.isRegistered(k)) throw new Error(`${k} is not registered`)
    ;(globalThis as unknown as { __keys: Record<string, () => void> }).__keys[k]()
  }, key)

/** Says a command. Ends when the speech server has the audio. */
async function speak(bar: Page): Promise<void> {
  await bar.waitForTimeout(700) // a second press right away counts as the key being held down
  await press(HOTKEY)
  await expect(bar.getByText('Listening for a command')).toBeVisible()
  await bar.waitForTimeout(1000)
  await press(HOTKEY)
  await expect.poll(() => !!waiting.speech, { timeout: 15_000 }).toBe(true)
}

test('Cancel and Escape end a command at every moment, and the next one works', async () => {
  const bar = await overlayPage(l.app)
  await bar.waitForLoadState('domcontentloaded')
  await watchHotkeys()
  const nothingHappened = async (): Promise<void> => {
    await expect.poll(barIsVisible).toBe(false)
    expect(await escapeIsOurs()).toBe(false) // other programs get it back
    expect(await clipboardText()).toBe('my own text')
  }

  await press(HOTKEY)
  await expect(bar.getByText('Listening for a command')).toBeVisible()
  await press('Escape')
  await nothingHappened()

  for (const how of ['Escape', 'Cancel']) {
    const end = (): Promise<void> => (how === 'Escape' ? press('Escape') : bar.getByRole('button', { name: 'Cancel' }).click())

    await speak(bar)
    await end()
    await nothingHappened()
    answer('speech', { text: 'Too late.' })

    await speak(bar)
    answer('speech', { text: 'Make it formal.' })
    await expect(bar.getByText('Rewriting...')).toBeVisible()
    await expect.poll(() => !!waiting.ai).toBe(true)
    await end()
    await nothingHappened()
    answer('ai', { choices: [{ message: { content: 'Too late.' } }] })
    await nothingHappened()
  }

  await speak(bar)
  answer('speech', { text: 'Make it formal.' })
  await expect.poll(() => !!waiting.ai).toBe(true)
  answer('ai', { choices: [{ message: { content: 'My formal text' } }] })
  // Not the clipboard yet: on Linux, reading it lets other events in, and an answer that arrives just then is broken.
  await expect.poll(barIsVisible).toBe(false)
  await expect.poll(clipboardText).toBe('My formal text')
  expect(await escapeIsOurs()).toBe(false)
})
