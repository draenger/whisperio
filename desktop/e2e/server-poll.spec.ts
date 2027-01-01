import { test, expect } from '@playwright/test'
import { createServer, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { launchApp, closeApp, openSettingsWindow, openTab, overlayPage } from './helpers'

// While Settings is open, an own server is asked every half a minute. It may cost money or be slow, so it must not get sound again and again.
type Answer = (res: ServerResponse, path: string, sound: boolean) => void
const json = (res: ServerResponse, status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
const V1 = '/v1/audio/transcriptions'
const only = (right: string, answer: Answer): Answer => (res, path, sound) => (path === right ? answer(res, path, sound) : json(res, 404, {}))

const KINDS: { name: string; v1?: boolean; ready: boolean; answer: Answer }[] = [
  { name: 'whisper.cpp', ready: true, answer: only('/inference', (res) => json(res, 400, {})) },
  { name: 'FastAPI', v1: true, ready: true, answer: only(V1, (res) => json(res, 422, {})) },
  { name: 'LocalAI', v1: true, ready: true, answer: only(V1, (res, _p, sound) => json(res, sound ? 200 : 500, { text: '' })) },
  { name: 'looks at no path', ready: true, answer: (res, _p, sound) => json(res, sound ? 200 : 400, { text: '' }) },
  { name: 'broken', v1: true, ready: false, answer: only(V1, (res) => json(res, 500, {})) },
  { name: 'says 400 to everything', v1: true, ready: false, answer: (res) => json(res, 400, {}) },
  { name: 'slow with sound', v1: true, ready: false, answer: only(V1, (res, _p, sound) => { if (!sound) json(res, 500, {}) }) },
  { name: 'loading its model', ready: false, answer: only('/inference', (res) => json(res, 503, {})) },
  { name: 'needs a key', v1: true, ready: false, answer: only(V1, (res) => json(res, 401, {})) },
  { name: 'wrong path', ready: false, answer: only(V1, (res) => json(res, 422, {})) },
  { name: 'web page', ready: false, answer: (res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>') }
]
const TICKS = 4

test('asking every half a minute: one short request when Ready, never sound over and over', async () => {
  test.setTimeout(180_000)
  const app = await launchApp({ settings: { providerChain: ['openai'] }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  try {
    for (const kind of KINDS) {
      const asked: { sound: boolean }[] = []
      const server = createServer((req, res) => {
        const parts: Buffer[] = []
        req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
          const sound = Buffer.concat(parts).includes('filename=')
          asked.push({ sound })
          kind.answer(res, req.url ?? '', sound)
        })
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${kind.v1 ? '/v1' : ''}`
      try {
        const page = await openSettingsWindow(app.app)
        await page.evaluate((openaiBaseUrl) => window.api.settings.save({ providerChain: ['selfhosted'], openaiBaseUrl }), url)
        await page.clock.install()
        await page.reload()
        const light = kind.ready ? page.getByText('Ready', { exact: true }) : page.getByText(/^(Server not ready|No answer yet)$/)
        await expect(light.first(), kind.name).toBeVisible({ timeout: 20_000 })
        const first = asked.splice(0)
        for (let i = 0; i < TICKS; i++) {
          const before = asked.length
          await page.clock.fastForward(30_000)
          await expect.poll(() => asked.length, kind.name).toBeGreaterThan(before)
          await page.waitForTimeout(400)
          await expect(light.first(), kind.name).toBeVisible()
        }
        const sounds = (all: { sound: boolean }[]): number => all.filter((a) => a.sound).length
        console.log(`${kind.name}: first ${first.length} (sound ${sounds(first)}), then ${asked.length} in ${TICKS} rounds (sound ${sounds(asked)})`)
        expect.soft(sounds(first), kind.name).toBeLessThanOrEqual(2) // the address, and the one it may be meant to be
        expect.soft(sounds(asked), kind.name).toBe(0)
        if (kind.ready) expect.soft(asked.length, kind.name).toBe(TICKS)
      } finally {
        server.closeAllConnections()
        await new Promise((r) => server.close(r))
      }
    }
  } finally {
    await closeApp(app)
  }
})

test('nobody is asked while the window cannot be seen, after it is closed, or at an address that is only being typed; a dictation goes on', async () => {
  const asked: { port: number; sound: boolean }[] = []
  let speech: ServerResponse | null = null
  const start = async (): Promise<{ url: string; stop: () => Promise<unknown> }> => {
    const server = createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
        const sound = Buffer.concat(parts).includes('filename=')
        asked.push({ port: req.socket.localPort!, sound })
        if (sound) speech = res
        else json(res, req.url === V1 ? 400 : 404, {})
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)) }
    }
  }
  const saved = await start()
  const typed = await start()
  const app = await launchApp({
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: saved.url, saveRecordings: true, restoreClipboard: false },
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
  })
  const cli = (flag: string): Promise<void> => app.app.evaluate(({ app: a }, f) => { a.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)
  try {
    const page = await openSettingsWindow(app.app)
    await page.clock.install()
    await page.reload()
    await expect(page.getByText('Ready', { exact: true })).toBeVisible()
    const round = async (): Promise<number> => {
      const before = asked.length
      await page.clock.fastForward(30_000)
      await page.waitForTimeout(400)
      return asked.length - before
    }
    expect(await round()).toBe(1)

    // While a dictation waits for its text: the question goes along, and both get their answer.
    const bar = await overlayPage(app.app)
    await cli('--start')
    await bar.getByTestId('overlay-stop').waitFor()
    await bar.waitForTimeout(800)
    expect(await round()).toBe(1)
    await cli('--stop')
    await expect.poll(() => !!speech).toBe(true)
    expect(await round()).toBe(1)
    json(speech!, 200, { text: 'Said meanwhile.' })
    await expect.poll(() => app.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Said meanwhile.')
    await expect(page.getByText('Ready', { exact: true })).toBeVisible()

    // Playwright keeps every page "visible", so the page is told.
    const see = (state: string): Promise<void> => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }) }, state)
    await see('hidden')
    expect(await round()).toBe(0)
    await see('visible')

    await openTab(page, 'Providers')
    const field = page.getByLabel('Server URL')
    if (!(await field.isVisible())) await page.getByLabel('Local Model settings').click()
    await field.fill(typed.url)
    expect(await round()).toBe(0)
    expect(asked.some((a) => typed.url.includes(`:${a.port}/`))).toBe(false)
    await field.fill(saved.url)
    expect(await round()).toBe(1)

    await page.close()
    const before = asked.length
    await bar.waitForTimeout(1000)
    expect(asked.length).toBe(before)
  } finally {
    await closeApp(app)
    await saved.stop()
    await typed.stop()
  }
})
