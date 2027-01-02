import { test, expect, type Page } from '@playwright/test'
import { randomBytes } from 'crypto'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeApp, killApp, launchApp, openSettingsWindow, openTab, type LaunchedApp } from './helpers'

// "Save recordings" is off: looks for the sound and the text in every byte of the profile and of the temporary folder.

const TEXT = 'Zażółć gęślą jaźń 7391.'
/** As large as a file may be: what does not fit in memory is what a browser puts on the disk. */
const SIZES = { 'small': 200_000, 'large': 24 * 1024 * 1024 }

let l: LaunchedApp
let server: Server
let temp: string
let mine: string
let answer: number | 'hold'
let got: number
const held: ServerResponse[] = []

test.beforeEach(async () => {
  answer = 200
  got = 0
  temp = mkdtempSync(join(tmpdir(), 'whisperio-temp-'))
  mine = mkdtempSync(join(tmpdir(), 'whisperio-mine-'))
  server = createServer((req, res) => {
    let size = 0
    req.on('data', (c: Buffer) => { size += c.length })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (size < 100_000) return void res.end(JSON.stringify({ text: '' })) // Settings asks whether it works
      got++
      if (answer === 'hold') return void held.push(res)
      res.statusCode = answer
      res.end(JSON.stringify(answer === 200 ? { text: TEXT } : { error: { message: TEXT } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  l = await launchApp({
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: false, keepText: false, cleanupEnabled: false },
    env: { TMPDIR: temp, TEMP: temp, TMP: temp }
  })
})
test.afterEach(async () => {
  await closeApp(l)
  for (const res of held.splice(0)) res.destroy()
  await new Promise((r) => server.close(r))
  for (const dir of [temp, mine]) rmSync(dir, { recursive: true, force: true })
})

/** Noise, so that no piece of it can be anywhere by chance. */
function soundFile(size: number): { path: string; pieces: Buffer[] } {
  const noise = randomBytes(size - 44)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(size - 8, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28)
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(size - 44, 40)
  const path = join(mine, 'noise.wav')
  writeFileSync(path, Buffer.concat([head, noise]))
  return { path, pieces: Array.from({ length: 16 }, (_, i) => noise.subarray(Math.floor((i * noise.length) / 16)).subarray(0, 24)) }
}

/** Files that have a piece of the sound or the text in them. */
function traces(pieces: Buffer[]): string[] {
  const needles = [...pieces, Buffer.from(TEXT), Buffer.from(TEXT, 'utf16le'), Buffer.from(JSON.stringify(TEXT).slice(1, -1))]
  return [l.userDataDir, temp].flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
    .filter((file) => { try { const all = readFileSync(file); return needles.some((n) => all.includes(n)) } catch { return false } })) // Windows locks some files of Chromium
}

async function recordingsPage(): Promise<Page> {
  const page = await openSettingsWindow(l.app)
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })) // the button is there on Windows only
  await page.reload()
  await openTab(page, 'Recordings')
  await expect(page.getByText('A sound file stays on this computer.')).toBeVisible()
  return page
}

test('the search finds what is there', () => {
  const { pieces } = soundFile(SIZES.small)
  expect(traces(pieces)).toEqual([])
  writeFileSync(join(temp, 'a'), pieces[3])
  writeFileSync(join(l.userDataDir, 'b'), `x${TEXT}`)
  expect(traces(pieces)).toHaveLength(2)
})

for (const [name, size] of Object.entries(SIZES)) {
  test(`a ${name} file leaves nothing behind: transcribed, refused, and with the program killed in the middle`, async () => {
    const { path, pieces } = soundFile(size)
    const page = await recordingsPage()
    await page.getByLabel('Sound file').setInputFiles(path)
    await expect(page.getByText(TEXT)).toBeVisible()
    expect(traces(pieces)).toEqual([])

    answer = 500
    await page.getByLabel('Sound file').setInputFiles(path)
    await expect(page.getByTestId('recordings-action-error')).toContainText('noise.wav')
    expect(traces(pieces)).toEqual([])

    answer = 'hold'
    const before = got
    await page.getByLabel('Sound file').setInputFiles(path)
    await expect.poll(() => got).toBeGreaterThan(before)
    expect(traces(pieces)).toEqual([])
    await killApp(l.app)
    expect(traces(pieces)).toEqual([])

    // The next start finds nothing to bring back.
    l = await launchApp({ userDataDir: l.userDataDir, env: { TMPDIR: temp, TEMP: temp, TMP: temp } })
    const again = await recordingsPage()
    expect(await again.evaluate(() => window.api.recordings.list())).toEqual([])
    expect(traces(pieces)).toEqual([])
    await closeApp({ ...l, userDataDir: join(mine, 'none') }) // an ordinary end writes what Chromium kept back
    expect(traces(pieces)).toEqual([])
  })
}
