import { test, expect } from '@playwright/test'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { readFileSync } from 'fs'
import { join } from 'path'
import { launchApp, closeApp, type LaunchedApp } from './helpers'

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
      uploads.push({ url: req.url ?? '', body: Buffer.concat(chunks) })
      res.setHeader('Content-Type', 'application/json')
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
  const overlay = await launched.app.firstWindow()
  await overlay.waitForLoadState('domcontentloaded')
  await launched.app.evaluate(({ clipboard }) => clipboard.writeText('before'))

  await toggle()
  await expect.poll(() =>
    launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))
  ).toBe(true)
  await overlay.waitForTimeout(1500) // record something
  await toggle()

  await expect
    .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 20_000 })
    .toBe('Hello from the test microphone.')

  expect(uploads).toHaveLength(1)
  expect(uploads[0].url).toContain('/audio/transcriptions')
  expect(uploads[0].body.includes('RIFF')).toBe(true) // whisper.cpp needs WAV, not WebM

  await expect.poll(() => {
    const index = JSON.parse(readFileSync(join(launched.userDataDir, 'recordings', 'index.json'), 'utf-8'))
    return index.recordings.map((r: { status: string; transcription?: string }) => [r.status, r.transcription])
  }).toEqual([['completed', 'Hello from the test microphone.']])
})
