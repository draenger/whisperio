import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeApp, killApp, launchApp, openSettingsWindow, openTab, type LaunchedApp } from './helpers'

// Real sound files (1.5 seconds of a tone) through the real app, to a server on this computer.

let l: LaunchedApp
let server: Server
let dir: string
let answer: number | 'hold' = 200
let got: Buffer[] = []
const held: ServerResponse[] = []

test.beforeEach(async () => {
  answer = 200
  got = []
  dir = mkdtempSync(join(tmpdir(), 'whisperio-files-'))
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      res.setHeader('Content-Type', 'application/json')
      // Settings asks the server whether it works, with a second of silence.
      const peak = body.subarray(body.indexOf('RIFF') + 44, -2_000).some((b) => b !== 0)
      if (!body.includes('filename=') || !peak) return void res.end(JSON.stringify({ text: '' }))
      got.push(body)
      if (answer === 'hold') return void held.push(res)
      res.statusCode = answer
      res.end(JSON.stringify({ text: 'Treść pliku.' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  l = await launchApp({ settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: true, cleanupEnabled: false } })
})
test.afterEach(async () => {
  await closeApp(l)
  for (const res of held.splice(0)) res.destroy()
  await new Promise((r) => server.close(r))
  rmSync(dir, { recursive: true, force: true })
})

/** The button is there on Windows only. */
async function recordingsPage(): Promise<Page> {
  const page = await openSettingsWindow(l.app)
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }))
  await page.reload()
  await openTab(page, 'Recordings')
  await expect(page.getByText('A sound file stays on this computer.')).toBeVisible()
  return page
}
const list = (page: Page): Promise<[string, string | undefined, number][]> =>
  page.evaluate(async () => (await window.api.recordings.list()).map((r) => [r.status, r.transcription || r.error, r.duration]))
const choose = (page: Page, file: string): Promise<void> => page.getByLabel('Sound file').setInputFiles(file)

test('every kind of file becomes one recording, and the original stays as it was', async () => {
  const page = await recordingsPage()
  let count = 0
  for (const kind of ['mp3', 'm4a', 'wav', 'ogg']) {
    const file = join(dir, `Łódź – zażółć gęślą jaźń.${kind}`)
    copyFileSync(join(__dirname, 'sounds', `tone.${kind}`), file)
    const before = { bytes: readFileSync(file), changed: statSync(file).mtimeMs }
    await choose(page, file)
    count++
    await expect.poll(() => list(page)).toEqual(Array(count).fill(['completed', 'Treść pliku.', 1.5]))
    expect(got).toHaveLength(count)
    expect({ bytes: readFileSync(file), changed: statSync(file).mtimeMs }).toEqual(before)
    await expect(page.getByText(/^Transcribing /)).toHaveCount(0)
  }
  // Counted like a dictation.
  const usage = await page.evaluate(() => window.api.usage.get())
  expect(Object.values(usage['selfhosted'])[0]).toMatchObject({ requests: 4, audioSeconds: 6 })
})

test('with "Save recordings" off nothing of the file stays in the app', async () => {
  const page = await recordingsPage()
  await page.evaluate(() => window.api.settings.save({ saveRecordings: false, keepText: false }))
  await choose(page, join(__dirname, 'sounds', 'tone.mp3'))
  await expect(page.getByText('Treść pliku.')).toBeVisible()
  expect(await list(page)).toEqual([])
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(page.getByText('Treść pliku.')).toHaveCount(0)

  await page.evaluate(() => window.api.settings.save({ keepText: true }))
  await choose(page, join(__dirname, 'sounds', 'tone.mp3'))
  await expect.poll(() => list(page)).toEqual([['completed', 'Treść pliku.', 1.5]])
  expect(await page.evaluate(async () => (await window.api.recordings.list())[0].filename)).toBe('')
})

test('a file that is not saved is not sent any further when its window is closed', async () => {
  const page = await recordingsPage()
  await page.evaluate(() => window.api.settings.save({ saveRecordings: false, keepText: false }))
  answer = 'hold'
  await choose(page, join(__dirname, 'sounds', 'tone.mp3'))
  await expect.poll(() => held.length).toBe(1)
  await page.close()
  await expect.poll(() => held[0].destroyed || held[0].socket?.destroyed === true).toBe(true)
  // Another one can be sent at once.
  answer = 200
  const again = await recordingsPage()
  await choose(again, join(__dirname, 'sounds', 'tone.mp3'))
  await expect(again.getByText('Treść pliku.')).toBeVisible()
})

test('what goes wrong is said, and the sound can be transcribed again', async () => {
  const page = await recordingsPage()
  const alert = page.getByTestId('recordings-action-error')
  const file = join(__dirname, 'sounds', 'tone.mp3')
  writeFileSync(join(dir, 'umowa.mp3'), '%PDF-1.7')
  await choose(page, join(dir, 'umowa.mp3'))
  await expect(alert).toContainText('although its name says so')
  expect(await list(page)).toEqual([])

  answer = 401
  await choose(page, file)
  await expect(alert).toContainText('tone.mp3: Your server did not accept the key')

  answer = 'hold'
  got = []
  await choose(page, file)
  await expect.poll(() => got.length).toBe(1)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Transcribe a file' })).toBeFocused()
  await expect.poll(async () => (await list(page))[0]).toEqual(['failed', 'This transcription was cancelled.', 1.5])

  await expect(page.getByText(/^Cancelling /)).toHaveCount(0)
  await choose(page, file)
  await expect.poll(() => got.length).toBe(2)
  await killApp(l.app)
  l = await launchApp({ userDataDir: l.userDataDir })
  answer = 200
  const again = await recordingsPage()
  await expect.poll(async () => (await list(again)).map(([status]) => status)).toEqual(['failed', 'failed', 'failed'])
  await again.locator('button[id^="recording-"]').first().hover()
  await again.getByRole('button', { name: 'Transcribe again', exact: true }).first().click()
  await expect.poll(async () => (await list(again)).map(([, text]) => text)).toContain('Treść pliku.')
  expect(await list(again)).toHaveLength(3)
})
