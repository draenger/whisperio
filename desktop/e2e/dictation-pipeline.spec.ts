import { test, expect } from '@playwright/test'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { readFileSync } from 'fs'
import { join } from 'path'
import { launchApp, closeApp, openSettingsWindow, openTab, type LaunchedApp, overlayPage } from './helpers'

// The product's core path, end to end in the real app: record (Chromium's fake
// microphone) -> send to a speech-to-text server (a stub on localhost, so no
// network and no key) -> put the text on the clipboard for pasting.

let launched: LaunchedApp
let server: Server
const uploads: { url: string; body: Buffer }[] = []

test.beforeEach(async () => {
  uploads.length = 0
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      res.setHeader('Content-Type', 'application/json')
      // Like the real programs. Settings asks the server whether it works, without a file.
      res.statusCode = req.url !== '/v1/audio/transcriptions' ? 404 : body.includes('filename=') ? 200 : 400
      if (res.statusCode !== 200) return void res.end('{}')
      uploads.push({ url: req.url ?? '', body })
      res.end(JSON.stringify({ text: 'Hello from the test microphone.' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  launched = await launchApp({
    args: ['--use-fake-device-for-media-stream'],
    settings: {
      providerChain: ['selfhosted'],
      openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      saveRecordings: true
    }
  })
})
test.afterEach(async () => {
  await closeApp(launched)
  await new Promise((r) => server.close(r))
})

/** Same path as running `Whisperio --toggle` while the app is open. */
const toggle = (): Promise<void> =>
  launched.app.evaluate(({ app }) => { app.emit('second-instance', {}, ['Whisperio', '--toggle'], '/') })

test('speech is recorded, transcribed by the configured server and put on the clipboard', async () => {
  const overlay = await overlayPage(launched.app)
  await overlay.waitForLoadState('domcontentloaded')
  await launched.app.evaluate(({ clipboard }) => clipboard.writeText('before'))

  await toggle()
  await expect.poll(() =>
    launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))
  ).toBe(true)
  await overlay.waitForTimeout(1500) // record something
  await toggle()

  await expect
    .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 20_000, intervals: [100] }) // it is there for 0.7 s only
    .toBe('Hello from the test microphone.')

  expect(uploads).toHaveLength(1)
  expect(uploads[0].url).toContain('/audio/transcriptions')
  expect(uploads[0].body.includes('RIFF')).toBe(true) // whisper.cpp needs WAV, not WebM

  await expect.poll(() => {
    const index = JSON.parse(readFileSync(join(launched.userDataDir, 'recordings', 'index.json'), 'utf-8'))
    return index.recordings.map((r: { status: string; transcription?: string }) => [r.status, r.transcription])
  }).toEqual([['completed', 'Hello from the test microphone.']])

  // It starts from the stored WebM; the local server must get WAV again, with sound in it.
  uploads.length = 0
  const page = await openSettingsWindow(launched.app)
  await openTab(page, 'Recordings')
  await page.getByText('Hello from the test microphone.').first().hover() // the row shows its buttons then
  await page.getByRole('button', { name: 'Transcribe again', exact: true }).first().click()
  await expect.poll(() => uploads.length, { timeout: 20_000 }).toBe(1)
  const start = uploads[0].body.indexOf('RIFF')
  expect(start).toBeGreaterThan(-1)
  // At least half a second at 16 kHz, 16 bit, and not only silence (the end is the rest of the form).
  const samples = uploads[0].body.subarray(start + 44)
  expect(samples.length).toBeGreaterThan(16_000)
  expect(samples.subarray(0, -1_000).some((b) => b !== 0)).toBe(true)

  // The list is open: what is dictated now shows up in it by itself.
  const rows = page.locator('button[id^="recording-"]')
  await expect(rows).toHaveCount(1)
  await toggle()
  await overlay.waitForTimeout(1500)
  await toggle()
  await expect(rows).toHaveCount(2)
})
