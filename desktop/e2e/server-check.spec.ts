import { test, expect } from '@playwright/test'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { launchApp, closeApp, openSettingsWindow, type LaunchedApp } from './helpers'

interface Asked { path: string; key?: string; body: string }
type Answer = (req: IncomingMessage, res: ServerResponse, body: string) => void
interface Running { url: string; asked: Asked[]; close: () => Promise<void> }

async function serve(answer: Answer): Promise<Running> {
  const asked: Asked[] = []
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
      const body = Buffer.concat(parts).toString('latin1')
      asked.push({ path: req.url ?? '', key: req.headers.authorization, body })
      answer(req, res, body)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) })
  }
}

const json = (status: number, body: unknown): Answer => (_req, res) => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}
/** Answers on one path; the rest is 404, as in the real programs. */
const at = (path: string, answer: Answer): Answer => (req, res, body) =>
  req.method === 'POST' && req.url === path ? answer(req, res, body) : void res.writeHead(404).end()
const hasFile = (body: string): boolean => body.includes('filename=')
const V1 = '/v1/audio/transcriptions'

let app: LaunchedApp
const running: Running[] = []
const start = async (answer: Answer): Promise<Running> => { const s = await serve(answer); running.push(s); return s }

test.beforeAll(async () => { app = await launchApp({ settings: { providerChain: ['openai'] } }) })
test.afterAll(() => closeApp(app))
test.afterEach(async () => { for (const s of running.splice(0)) await s.close() })

/** Through the same way as the button, with the real network of the app. */
async function check(address: string, key = '', keyServer = new URL(address).origin): Promise<{ ok: boolean; message: string; suggestion?: string }> {
  const page = await openSettingsWindow(app.app)
  return page.evaluate(([a, k, o]) => window.api.server.check(a, k, o, 'small'), [address, key, keyServer])
}

test('a working server is Ready, whatever it says about a request without sound', async () => {
  const whisperCpp = await start(at('/inference', json(400, { error: "no 'file' field in the request" })))
  expect(await check(whisperCpp.url)).toMatchObject({ ok: true })
  const fastApi = await start(at(V1, json(422, { detail: [{ loc: ['body', 'file'], msg: 'Field required' }] })))
  expect(await check(`${fastApi.url}/v1`)).toMatchObject({ ok: true })
  expect(await check(`${fastApi.url}/v1/`)).toMatchObject({ ok: true })
  // LocalAI calls a missing file an error of its own.
  const localAi = await start(at(V1, (req, res, body) => (hasFile(body) ? json(200, { text: '' }) : json(500, { error: { message: 'there is no uploaded file' } }))(req, res, body)))
  expect(await check(`${localAi.url}/v1`)).toMatchObject({ ok: true })
  // A small program of one's own that does not look at the path.
  const anyPath = await start((req, res, body) => (hasFile(body) ? json(200, { text: 'hm' }) : json(400, {}))(req, res, body))
  expect(await check(anyPath.url)).toMatchObject({ ok: true })
  for (const s of running) expect(s.asked.every((a) => !a.body.includes('OpusHead'))).toBe(true)
})

test('the first click on "Check server" counts, also when leaving the field completes the address', async () => {
  const s = await start(at('/inference', json(400, { error: "no 'file' field in the request" })))
  const page = await openSettingsWindow(app.app)
  await page.evaluate((url) => window.api.settings.save({ providerChain: ['selfhosted'], openaiBaseUrl: url }), 'http://127.0.0.1:9')
  await page.reload()
  await page.getByRole('button', { name: 'Providers', exact: true }).click()
  const field = page.getByLabel('Server URL')
  if (!(await field.isVisible())) await page.getByLabel('Local Model settings').click()
  await field.fill(s.url.replace('http://', ''))
  const button = await page.getByRole('button', { name: 'Check server' }).boundingBox()
  await page.mouse.move(button!.x + button!.width / 2, button!.y + button!.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(100) // a person's click is not that quick
  await page.mouse.up()
  await expect(page.getByText('answers and can turn speech into text')).toBeVisible()
  await expect(page.getByText(`Changed to ${s.url}`)).toBeVisible()
})

test('a server that cannot turn speech into text is never Ready', async () => {
  const dead = await serve(json(200, {}))
  await dead.close()
  expect(await check(dead.url)).toMatchObject({ ok: false, message: expect.stringContaining('No answer') })
  const cases: [Answer, RegExp][] = [
    [json(404, {}), /no speech to text at this address/],
    [json(405, {}), /no speech to text at this address/],
    [json(500, {}), /not ready.*error 500/],
    [json(503, {}), /not ready.*error 503/],
    [json(401, {}), /needs a key/],
    [json(200, { hello: 'world' }), /no speech to text at this address/],
    [json(400, { error: 'bad request' }), /no speech to text at this address/],
    [(_q, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Router</html>'), /no speech to text at this address/],
    [(q) => void q.socket.destroy(), /No answer/]
  ]
  for (const [answer, message] of cases) {
    const s = await start(answer)
    expect(await check(s.url)).toMatchObject({ ok: false, message: expect.stringMatching(message) })
  }
  const key = await start(json(401, {}))
  expect(await check(key.url, 'secret')).toMatchObject({ ok: false, message: expect.stringContaining('does not accept this key') })
  expect(await check(key.url, 'se\u2022cret')).toMatchObject({ ok: false, message: expect.stringContaining('key') })
})

test('a slow server is called slow, not dead', async () => {
  const slow = await start((req, res, body) => void setTimeout(() => json(400, {})(req, res, body), 9000))
  expect(await check(slow.url)).toMatchObject({ ok: false, message: expect.stringContaining('did not answer in time') })
})

test('a redirect inside the same server: Ready, and a dictation works', async () => {
  const s = await start((req, res, body) => {
    if (req.url === V1) return void res.writeHead(307, { location: '/speech' }).end()
    return at('/speech', (q, r, b) => (hasFile(b) ? json(200, { text: 'it works' }) : json(400, {}))(q, r, b))(req, res, body)
  })
  expect(await check(`${s.url}/v1`, 'secret')).toMatchObject({ ok: true })
  const page = await openSettingsWindow(app.app)
  await page.evaluate((url) => window.api.settings.save({ providerChain: ['selfhosted'], openaiBaseUrl: `${url}/v1`, sttApiKey: 'secret', sttApiKeyServer: url }), s.url)
  const wav = Buffer.alloc(32044)
  wav.write('RIFF'); wav.write('WAVEfmt ', 8)
  expect(await page.evaluate((b) => window.api.dictation.transcribe(new Uint8Array(b).buffer, 'audio.wav', new Uint8Array(b).buffer), [...wav])).toBe('it works')
})

test('a redirect to another address is not followed: nothing arrives there, and the message says so', async () => {
  const other = await start(json(400, {}))
  for (const status of [301, 302, 303, 307, 308]) {
    const first = await start((req, res) => void res.writeHead(status, { location: `${other.url}${req.url}` }).end())
    expect(await check(first.url, 'secret')).toMatchObject({ ok: false, message: expect.stringContaining('another address') })
    expect(first.asked[0].key).toBe('Bearer secret')
  }
  // Nor does a dictation follow.
  const first = await start((req, res) => void res.writeHead(307, { location: `${other.url}${req.url}` }).end())
  const page = await openSettingsWindow(app.app)
  await page.evaluate((url) => window.api.settings.save({ providerChain: ['selfhosted'], openaiBaseUrl: `${url}/v1`, sttApiKey: 'secret', sttApiKeyServer: url }), first.url)
  const wav = Buffer.alloc(32044)
  wav.write('RIFF'); wav.write('WAVEfmt ', 8)
  await expect(page.evaluate((b) => window.api.dictation.transcribe(new Uint8Array(b).buffer, 'audio.wav', new Uint8Array(b).buffer), [...wav])).rejects.toThrow()
  expect(first.asked.some((a) => hasFile(a.body))).toBe(true)
  expect(other.asked).toEqual([])
})
