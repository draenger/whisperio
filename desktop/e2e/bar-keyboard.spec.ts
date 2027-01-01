import { test, expect, type Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { launchApp, closeApp, overlayPage, type LaunchedApp } from './helpers'

// Real keys in a real window manager; the other tests only send the page its events.
const has = (program: string): boolean => { try { execFileSync('which', [program]); return true } catch { return false } }
test.skip(process.platform !== 'linux' || !['openbox', 'xdotool', 'xev'].every(has), 'needs openbox, xdotool and xev')

const x = (...args: string[]): string => execFileSync('xdotool', args).toString().trim()
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let l: LaunchedApp
let bar: Page
let editor: string
/** Keys that arrived in the other window. */
let keys = 0
let requests = 0
const running: ChildProcess[] = []
const server = createServer((req, res) => { req.resume().on('end', () => { requests++; res.writeHead(401).end('{}') }) })
const cli = (flag: string): Promise<void> => l.app.evaluate(({ app }, f) => { app.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)
const keyOn = (): Promise<boolean> => l.app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Ctrl+Alt+Enter'))
const focused = (): Promise<string> => bar.evaluate(() => (document.hasFocus() ? document.activeElement?.textContent ?? '' : 'elsewhere'))
const inEditor = (): string => x('getactivewindow')
async function fail(): Promise<void> {
  await cli('--start')
  await bar.getByTestId('overlay-stop').waitFor()
  await bar.waitForTimeout(1200)
  await cli('--stop')
  await expect(bar.getByText('Not transcribed')).toBeVisible()
}
async function choose(): Promise<void> {
  x('key', 'ctrl+alt+Return')
  await expect.poll(focused).toBe('Try again')
  await sleep(450) // longer than an Enter still held down is ignored
}

test.beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  running.push(spawn('openbox', [], { stdio: 'ignore' }))
  await sleep(1000)
  const other = spawn('xev', ['-event', 'keyboard'], { stdio: ['ignore', 'pipe', 'ignore'] })
  other.stdout.on('data', (text: Buffer) => { keys += text.toString().split('KeyPress event').length - 1 })
  running.push(other)
  editor = x('search', '--sync', '--name', '^Event Tester$').split('\n')[0]
  l = await launchApp({
    args: ['--use-fake-device-for-media-stream'],
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: false }
  })
  bar = await overlayPage(l.app)
  await bar.waitForLoadState('load')
})
test.afterAll(async () => {
  await closeApp(l)
  for (const p of running) p.kill()
  await new Promise((r) => server.close(r))
})
test.beforeEach(() => { x('windowactivate', '--sync', editor) })

test('while nothing waits, the key belongs to other programs', async () => {
  expect(await keyOn()).toBe(false)
  x('key', 'ctrl+alt+Return')
  await expect.poll(() => keys).toBeGreaterThan(0)
})

test('the key, Tab and Esc: nothing is decided, and the keyboard is back in the other window', async () => {
  await fail()
  expect(inEditor()).toBe(editor) // the bar itself takes no keyboard
  expect(await keyOn()).toBe(true)
  await choose()
  for (const name of ['Save', 'Discard', 'Try again']) {
    x('key', 'Tab')
    await expect.poll(focused).toBe(name)
  }
  const asked = requests
  x('key', 'Escape')
  await expect.poll(inEditor).toBe(editor)
  await expect(bar.getByText('Not transcribed')).toBeVisible()
  const before = keys
  x('type', 'abc')
  await expect.poll(() => keys).toBe(before + 3)
  expect(requests).toBe(asked)
})

test('the Enter of the key itself, held down for two seconds, chooses nothing', async () => {
  const before = keys
  x('keydown', 'a')
  await sleep(1500)
  x('keyup', 'a')
  await expect.poll(() => keys).toBeGreaterThan(before + 5) // a key that is held does repeat here
  const asked = requests
  x('keydown', 'ctrl', 'keydown', 'alt', 'keydown', 'Return')
  await sleep(2000)
  x('keyup', 'Return', 'keyup', 'alt', 'keyup', 'ctrl')
  await expect.poll(focused).toBe('Try again')
  // The same with the modifiers let go first: then it is a plain Enter that repeats.
  x('key', 'Escape')
  await expect.poll(inEditor).toBe(editor)
  x('keydown', 'ctrl', 'keydown', 'alt', 'keydown', 'Return', 'sleep', '0.1', 'keyup', 'alt', 'keyup', 'ctrl')
  await sleep(2000)
  x('keyup', 'Return')
  await expect.poll(focused).toBe('Try again')
  expect(requests).toBe(asked)
  await expect(bar.getByText('Not transcribed')).toBeVisible()
  x('key', 'Escape')
  await expect.poll(inEditor).toBe(editor)
})

test('Enter on "Try again" asks the server once more; "Discard" asks first; then the key is free again', async () => {
  const asked = requests
  await choose()
  x('key', 'Return')
  await expect.poll(() => requests).toBe(asked + 1)
  await expect.poll(inEditor).toBe(editor)
  await expect(bar.getByText('Not transcribed')).toBeVisible()
  await expect.poll(keyOn).toBe(true)
  await choose()
  x('key', 'Tab', 'Tab')
  x('key', 'Return')
  await expect(bar.getByText('Really?')).toBeVisible()
  x('key', 'Return')
  await expect(bar.getByTestId('overlay-unsaved')).toBeHidden()
  await expect.poll(inEditor).toBe(editor)
  await expect.poll(keyOn).toBe(false)
  const before = keys
  x('key', 'ctrl+alt+Return')
  await expect.poll(() => keys).toBeGreaterThan(before)
})
