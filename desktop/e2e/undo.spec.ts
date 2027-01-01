import { test, expect, type Page } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { existsSync, readdirSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { launchApp, closeApp, overlayPage, type LaunchedApp } from './helpers'

/** How often Escape is pressed, each time at another moment. */
const ROUNDS = Number(process.env['UNDO_ROUNDS'] ?? 2)
const FIRST = Number(process.env['UNDO_FIRST'] ?? 0)
const UNDO_MS = 6000

/** Files with sound in them, whatever their name is. */
const withAudio = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => { try { const all = readFileSync(file); return all.includes('OpusHead') || all.includes('WAVEfmt') } catch { return false } })

type Watched = Window & { tracks: WeakRef<MediaStreamTrack>[]; ends: number[]; pieces: WeakRef<Blob>[] }

let l: LaunchedApp
let bar: Page
let uploads = 0
const server = createServer((req, res) => {
  req.resume().on('end', () => { uploads++; res.end(JSON.stringify({ text: `Text ${uploads}.` })) })
})

const settings = (): Record<string, unknown> => ({
  providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: true, recordingSounds: false
})
const cli = (flag: string): Promise<void> => l.app.evaluate(({ app }, f) => { app.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)

/** Notes every open microphone and every piece of sound, without keeping the sound alive. */
async function watch(): Promise<void> {
  bar = await overlayPage(l.app)
  await bar.waitForLoadState('load')
  await bar.evaluate(() => {
    const w = window as unknown as Watched
    w.tracks = []; w.ends = []; w.pieces = []
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await open(c)
      for (const track of stream.getTracks()) {
        w.tracks.push(new WeakRef(track))
        const stop = track.stop.bind(track)
        track.stop = () => { stop(); w.ends.push(Date.now()) }
      }
      return stream
    }
    const start = MediaRecorder.prototype.start
    MediaRecorder.prototype.start = function (...a) {
      this.addEventListener('dataavailable', (e) => { w.pieces.push(new WeakRef((e as BlobEvent).data)) })
      return start.apply(this, a)
    }
  })
}
const openMicrophones = (): Promise<number> => bar.evaluate(() => (window as unknown as Watched).tracks.filter((t) => t.deref()?.readyState === 'live').length)
/** Pieces of sound that something still holds, among the first `count`. */
async function piecesInMemory(count = Infinity): Promise<number> {
  const cdp = await bar.context().newCDPSession(bar)
  await cdp.send('HeapProfiler.collectGarbage')
  await cdp.detach()
  return bar.evaluate((n) => (window as unknown as Watched).pieces.slice(0, n).filter((p) => p.deref()).length, count === Infinity ? undefined : count)
}
async function record(ms: number): Promise<void> {
  await expect(async () => { // refused while the last text is still being pasted
    await cli('--start')
    await bar.getByTestId('overlay-stop').waitFor({ timeout: 1000 })
  }).toPass({ timeout: 10_000 })
  await expect.poll(openMicrophones).toBe(1)
  await bar.waitForTimeout(ms)
}
/** Milliseconds from Escape until the microphone was closed. */
async function escape(): Promise<number> {
  const at = Date.now()
  await cli('--cancel')
  await expect.poll(openMicrophones, { intervals: [5] }).toBe(0)
  return (await bar.evaluate(() => (window as unknown as Watched).ends.at(-1)!)) - at
}

test.beforeAll(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', r)))
test.afterAll(() => new Promise((r) => server.close(r)))
test.beforeEach(async () => {
  test.setTimeout(60_000 + ROUNDS * 20_000)
  uploads = 0
  l = await launchApp({ args: ['--use-fake-device-for-media-stream'], settings: settings() })
  await watch()
})
test.afterEach(() => closeApp(l))

test('after Escape the microphone is closed at once, and after six seconds the recording is nowhere', async () => {
  const closed: number[] = []
  for (let i = 0; i < ROUNDS; i++) {
    const ms = 2000 + Math.round(((FIRST + i) * 2711) % 2500)
    await record(ms)
    closed.push(await escape())
    expect(withAudio(l.userDataDir), `round ${i}: on disk while Undo is offered`).toEqual([])
    await expect(bar.getByText('Undo')).toBeVisible()
    await bar.waitForTimeout(UNDO_MS - 1000)
    expect(await piecesInMemory(), `round ${i}: still there to be brought back`).toBeGreaterThan(0)
    await expect(bar.getByText('Undo')).toBeHidden({ timeout: 2000 })
    await expect.poll(() => piecesInMemory(), `round ${i}: in memory after the offer`).toBe(0)
    expect(withAudio(l.userDataDir), `round ${i}: on disk after the offer`).toEqual([])
  }
  console.log('microphone closed after ms:', closed.join(' '))
  expect(Math.max(...closed)).toBeLessThan(300)
  expect(uploads).toBe(0)
})

test('a program that is killed while Undo is offered leaves no sound behind', async () => {
  const launch = { args: ['--use-fake-device-for-media-stream'], userDataDir: l.userDataDir }
  for (let i = 0; i < ROUNDS; i++) {
    await record(2300)
    await escape()
    await bar.waitForTimeout(((FIRST + i) * 1700) % 5000)
    const gone = new Promise((r) => l.app.process().once('exit', r))
    l.app.process().kill('SIGKILL')
    await gone
    expect(withAudio(l.userDataDir)).toEqual([])
    for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(join(l.userDataDir, lock), { force: true })
    l = await launchApp(launch)
    await watch()
    await bar.waitForTimeout(500)
    const index = join(l.userDataDir, 'recordings', 'index.json')
    expect(existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')).recordings : []).toEqual([])
  }
})

test('a new dictation while Undo is offered: the old one is gone, and only the new one is transcribed', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    await record(2300)
    const before = await bar.evaluate(() => (window as unknown as Watched).pieces.length)
    await escape()
    await bar.waitForTimeout(((FIRST + i) * 1300) % 5500)
    await record(1200)
    await expect(bar.getByText('Undo')).toBeHidden()
    await expect.poll(() => piecesInMemory(before)).toBe(0)
    await cli('--stop')
    await expect.poll(() => uploads).toBe(i + 1)
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`Text ${i + 1}.`)
    await expect(bar.getByTestId('overlay-pill')).toBeHidden()
  }
})

test('Undo brings back what was said, until the last moment, and never opens the microphone', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    await record(2300)
    await escape()
    await bar.waitForTimeout(((FIRST + i) * 1900) % 5300)
    const opened = await bar.evaluate(() => (window as unknown as Watched).tracks.length)
    await bar.getByText('Undo').dblclick()
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`Text ${i + 1}.`)
    await expect(bar.getByTestId('overlay-pill')).toBeHidden()
    expect(await bar.evaluate(() => (window as unknown as Watched).tracks.length)).toBe(opened)
    expect(uploads).toBe(i + 1)
  }
})
