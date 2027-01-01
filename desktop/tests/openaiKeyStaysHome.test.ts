import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The OpenAI key goes to OpenAI only; another server gets it when the user said so. */
const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, sent: [] as { to: string; key: string | null; text: boolean }[], up: new Set<string>() }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings, getActiveVocabulary: () => '' }))
vi.mock('../src/main/recordingStore', () => ({ getRecording: () => null, updateRecording: async () => null }))
vi.mock('../src/main/localServer', () => ({ getServerStatus: () => ({ port: 8178 }) }))
vi.mock('active-win', () => ({ default: vi.fn() }))
const told = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  Notification: class { static isSupported = (): boolean => true; constructor(o: { body: string }) { told(o.body) } once = vi.fn(); show = vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  app: { isPackaged: true, getPath: () => '.' }
}))
vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
  const u = new URL(String(url))
  h.sent.push({ to: u.origin, key: new Headers(init?.headers).get('authorization'), text: init?.method === 'POST' })
  if (!h.up.has(u.origin)) throw new Error('refused')
  return new Response(JSON.stringify({ data: [], choices: [{ message: { content: 'tidy' } }] }))
})

import { __resetCleanupCandidatesCacheForTests, applyCleanup, cleanupOnDemand, rewriteClipboardForCommand } from '../src/main/cleanup'

const OLLAMA = 'http://127.0.0.1:11434'
const WAYS: Record<string, () => Promise<unknown>> = {
  'after a dictation': () => applyCleanup(h.settings as never, 'some words', null),
  'on request': () => cleanupOnDemand('some words', {}, null),
  'command mode': () => rewriteClipboardForCommand('some words', 'shorter')
}
const run = async (way: string, over: object): Promise<void> => {
  h.settings = { cleanupEnabled: true, cleanupAuto: true, cleanupMode: 'full', openaiApiKey: 'sk-openai', ...over }
  await WAYS[way]().catch(() => {})
}
const keysTo = (origin: string): (string | null)[] => [...new Set(h.sent.filter((s) => s.to === origin).map((s) => s.key))]

beforeEach(() => { h.sent = []; h.up = new Set(); told.mockClear(); __resetCleanupCandidatesCacheForTests() })

describe.each(Object.keys(WAYS))('the OpenAI key: %s', (way) => {
  it('a local model that does not answer is not asked again with the OpenAI key', async () => {
    await run(way, { aiProvider: 'local', aiBaseUrl: OLLAMA })
    expect(h.sent.length).toBeGreaterThan(0)
    expect(h.sent.filter((s) => s.key !== null)).toEqual([])
  })

  it('an address left from before is not used by other providers', async () => {
    await run(way, { aiProvider: 'anthropic', anthropicApiKey: 'a', aiBaseUrl: OLLAMA })
    expect(keysTo(OLLAMA)).toEqual([])
  })

  const PROXY = 'https://proxy.example.com'
  const proxied = { aiProvider: 'openai', aiBaseUrl: `${PROXY}/` }

  it('OpenAI itself gets it, also when its address is written out', async () => {
    h.up.add('https://api.openai.com')
    await run(way, { aiProvider: 'openai' })
    await run(way, { aiProvider: 'openai', aiBaseUrl: 'https://api.openai.com' })
    expect(keysTo('https://api.openai.com')).toEqual(['Bearer sk-openai'])
  })

  it('after an update nothing at all goes to another server until the user decides', async () => {
    h.up.add(PROXY)
    await run(way, proxied)
    expect(h.sent).toEqual([])
  })

  it('works as before once the user said that it may have the key', async () => {
    h.up.add(PROXY)
    await run(way, { ...proxied, aiServerKey: 'sk-openai', aiServerKeyServer: PROXY })
    expect(keysTo(PROXY)).toEqual(['Bearer sk-openai'])
    expect(h.sent.some((s) => s.text)).toBe(true)
  })

  it('a server has its own key, or none', async () => {
    h.up.add(PROXY)
    await run(way, { ...proxied, aiServerKey: 'own', aiServerKeyServer: PROXY })
    expect(keysTo(PROXY)).toEqual(['Bearer own'])
    h.sent = []
    await run(way, { ...proxied, aiServerKey: '', aiServerKeyServer: PROXY })
    expect(keysTo(PROXY)).toEqual([null])
    h.sent = []
    h.up.add(OLLAMA)
    await run(way, { aiProvider: 'local', aiBaseUrl: OLLAMA, aiServerKey: 'own', aiServerKeyServer: OLLAMA })
    expect(keysTo(OLLAMA)).toEqual(['Bearer own'])
  })

  it('a key of one server is not sent to another', async () => {
    await run(way, { aiProvider: 'local', aiBaseUrl: OLLAMA, aiServerKey: 'own', aiServerKeyServer: PROXY })
    expect(h.sent.filter((s) => s.key !== null)).toEqual([])
    h.sent = []
    await run(way, { ...proxied, aiServerKey: 'own', aiServerKeyServer: OLLAMA })
    expect(h.sent).toEqual([])
  })

  it('without an OpenAI key there is nothing to decide', async () => {
    h.up.add(OLLAMA)
    await run(way, { aiProvider: 'openai', aiBaseUrl: OLLAMA, openaiApiKey: '' })
    expect(keysTo(OLLAMA)).toEqual([null])
  })
})

it('says once why the cleanup waits, with the name of the server', async () => {
  const over = { aiProvider: 'openai', aiBaseUrl: 'https://proxy.example.com' }
  await run('after a dictation', over)
  await run('after a dictation', over)
  await run('on request', over)
  expect(told.mock.calls).toEqual([['Nothing is sent to proxy.example.com until you choose which key it gets. Click to choose.']])
})
