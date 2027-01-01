import { vi, describe, it, expect, beforeEach } from 'vitest'

// Every request the app makes is caught here: nothing leaves the machine.
const sent: { url: string; auth: string }[] = []
const settings: { current: Record<string, unknown> } = { current: {} }

vi.mock('../src/main/settingsManager', () => ({
  loadSettings: () => settings.current,
  getActiveVocabulary: () => ''
}))

vi.mock('electron', () => ({
  net: {
    request: (options: string | { url: string }) => {
      const entry = { url: typeof options === 'string' ? options : options.url, auth: '' }
      sent.push(entry)
      const listeners: Record<string, (err: Error) => void> = {}
      return {
        setHeader: (_name: string, value: string) => { entry.auth += `${value} ` },
        write: () => {},
        abort: () => {},
        on: (event: string, handler: (err: Error) => void) => { listeners[event] = handler },
        end: () => queueMicrotask(() => listeners.error?.(new Error('refused')))
      }
    }
  },
  Notification: class { static isSupported = (): boolean => false },
  BrowserWindow: { getAllWindows: () => [] },
  app: { isPackaged: false }
}))

import { transcribeConversation, rewriteClipboardForCommand, cleanupOnDemand, __resetCleanupCandidatesCacheForTests } from '../src/main/transcribe'

const KEYS = {
  openaiApiKey: 'sk-openai', elevenlabsApiKey: 'k-eleven', deepgramApiKey: 'k-deepgram', assemblyaiApiKey: 'k-assembly',
  groqApiKey: 'k-groq', mistralApiKey: 'k-mistral', replicateApiKey: 'k-replicate', anthropicApiKey: 'k-anthropic',
  openaiBaseUrl: 'http://127.0.0.1:8178'
}
const HOSTS: Record<string, string> = {
  elevenlabs: 'api.elevenlabs.io', openai: 'api.openai.com', deepgram: 'api.deepgram.com', assemblyai: 'api.assemblyai.com'
}
const ALL = [...Object.keys(HOSTS), 'groq', 'mistral', 'replicate', 'selfhosted']
const SETS = Array.from({ length: 2 ** ALL.length - 1 }, (_, i) => ALL.filter((_p, bit) => (i + 1) & (1 << bit)))

let failWith: () => Promise<unknown>

beforeEach(() => {
  sent.length = 0
  failWith = () => Promise.reject(new Error('refused'))
  vi.stubGlobal('fetch', (url: string, init?: { headers?: Record<string, string> }) => {
    sent.push({ url: String(url), auth: Object.values(init?.headers ?? {}).join(' ') })
    return failWith()
  })
  __resetCleanupCandidatesCacheForTests()
})

describe('a conversation goes only to a provider that is turned on, with every key saved', () => {
  it(`holds for all ${SETS.length} sets of providers, in both orders`, async () => {
    const wrong: string[] = []
    for (const chain of SETS.flatMap((s) => [s, [...s].reverse()])) {
      sent.length = 0
      settings.current = { ...KEYS, providerChain: chain, transcriptionLanguage: 'auto' }
      await transcribeConversation(Buffer.from('audio'), 'clip.webm').catch(() => {})
      const expected = chain.find((p) => p in HOSTS)
      const hosts = [...new Set(sent.map((s) => new URL(s.url).hostname))]
      if (hosts.join() !== (expected ? HOSTS[expected] : '')) wrong.push(`${chain.join('+')} -> ${hosts.join() || 'nothing'}`)
    }
    expect(wrong).toEqual([])
  })
})

describe('the OpenAI key does not go to the address of another AI provider', () => {
  const cases = ['local', 'anthropic', 'replicate'].flatMap((aiProvider) =>
    ['http://127.0.0.1:11434', 'http://192.168.1.20:8080/v1', 'http://model.local:1234', 'https://llm.example.com'].flatMap((aiBaseUrl) =>
      ['refused', 'error 500'].map((answer) => ({ aiProvider, aiBaseUrl, answer }))))

  it.each(cases)('$aiProvider, $aiBaseUrl, $answer', async ({ aiProvider, aiBaseUrl, answer }) => {
    if (answer === 'error 500') failWith = async () => ({ ok: false, status: 500, text: async () => '', json: async () => ({}) })
    settings.current = { ...KEYS, aiProvider, aiBaseUrl, cleanupEnabled: true, cleanupMode: 'light' }
    await rewriteClipboardForCommand('words', 'shorter').catch(() => {})
    await cleanupOnDemand('words').catch(() => {})
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.filter((s) => s.auth.includes('sk-openai') && new URL(s.url).hostname !== 'api.openai.com')).toEqual([])
  })
})
