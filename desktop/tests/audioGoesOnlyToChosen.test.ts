import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The promise of the README: "Audio goes only to the provider you picked". Every way audio can leave, with a key for everyone. */
const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, hosts: [] as string[], entry: {} as Record<string, unknown>, noted: [] as string[], unknown: 0 }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings, getActiveVocabulary: () => '' }))
vi.mock('../src/main/recordingStore', () => ({
  getRecording: () => h.entry,
  getRecordingAudio: () => Buffer.from('audio'),
  updateRecording: async (_id: string, u: object) => ({ ...h.entry, ...u }),
  noteAudioWentTo: async (_id: string, place: string) => { await new Promise((r) => setImmediate(r)); h.noted.push(place) }
}))
vi.mock('../src/main/localServer', () => ({ getServerStatus: () => ({ port: 8178 }), ensureManagedServerForUrl: async () => {} }))
vi.mock('active-win', () => ({ default: vi.fn() }))
// Nothing leaves this test: every request is noted and refused.
const refuse = (url: string): never => {
  h.hosts.push(new URL(url).hostname)
  if (h.noted.length === 0) h.unknown++
  throw new Error('offline')
}
vi.mock('electron', () => ({
  net: { request: (o: { url: string } | string) => refuse(typeof o === 'string' ? o : o.url), fetch: async (u: string) => refuse(String(u)) },
  Notification: class { static isSupported = (): boolean => false },
  BrowserWindow: { getAllWindows: () => [] },
  app: { isPackaged: true, getPath: () => '.' }
}))
vi.stubGlobal('fetch', async (u: string) => refuse(String(u)))

import { getConfiguredDiarizingProvider, transcribeAudio, transcribeConversation } from '../src/main/transcribe'
import { reprocessRecording } from '../src/main/reprocess'
import { enginesToPickFrom } from '../src/main/stt/chosen'

const HOST: Record<string, string> = {
  openai: 'api.openai.com',
  elevenlabs: 'api.elevenlabs.io',
  groq: 'api.groq.com',
  deepgram: 'api.deepgram.com',
  assemblyai: 'api.assemblyai.com',
  mistral: 'api.mistral.ai',
  replicate: 'api.replicate.com',
  selfhosted: '192.168.1.5'
}
const ALL_KEYS = {
  openaiApiKey: 'k', elevenlabsApiKey: 'k', groqApiKey: 'k', deepgramApiKey: 'k', assemblyaiApiKey: 'k', mistralApiKey: 'k',
  replicateApiKey: 'k', openaiBaseUrl: 'http://192.168.1.5:9000', transcriptionLanguage: 'auto', cleanupAuto: false
}
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])
const SPEAKERS = ['elevenlabs', 'openai', 'deepgram', 'assemblyai']

/** Command mode and system audio come in through the same call as a dictation. */
const PLAIN: Record<string, () => Promise<unknown>> = {
  'dictation, command, system audio': () => transcribeAudio(Buffer.from('a'), 'a.webm', null, { buffer: WAV, filename: 'audio.wav' }, { fromDictation: true }),
  're-transcribe': () => {
    h.entry = { id: '1', filename: 'a.webm', provider: 'openai' }
    return reprocessRecording('1', WAV)
  }
}
const TALK: Record<string, () => Promise<unknown>> = {
  conversation: () => transcribeConversation(Buffer.from('a'), 'a.webm'),
  're-transcribe of a conversation': () => {
    h.entry = { id: '1', filename: 'a.webm', provider: 'conversation' }
    return reprocessRecording('1')
  }
}
const sent = async (run: () => Promise<unknown>, over: object): Promise<string[]> => {
  h.settings = { ...ALL_KEYS, ...over }
  await run().catch(() => {})
  return [...new Set(h.hosts)]
}

beforeEach(() => { h.hosts = []; h.noted = []; h.unknown = 0 })

describe('audio goes only to a chosen provider', () => {
  for (const [way, run] of Object.entries(PLAIN)) {
    it.each(Object.keys(HOST))(`${way}: only %s`, async (id) => {
      expect(await sent(run, { providerChain: [id] })).toEqual([HOST[id]])
    })
    it(`${way}: a backup is one from the list, in its order`, async () => {
      expect(await sent(run, { providerChain: ['groq', 'mistral'], fallbackEnabled: true })).toEqual([HOST.groq, HOST.mistral])
    })
    it(`${way}: on-device was chosen and is off or missing: nobody else gets it`, async () => {
      expect(await sent(run, { providerChain: ['parakeet'], experimentalParakeet: false })).toEqual([])
      expect(await sent(run, { providerChain: ['parakeet'], experimentalParakeet: true })).toEqual([])
    })
    it(`${way}: the chosen one has no key: nobody else gets it`, async () => {
      expect(await sent(run, { providerChain: ['openai'], openaiApiKey: '' })).toEqual([])
    })
  }

  for (const [way, run] of Object.entries(TALK)) {
    it.each(Object.keys(HOST))(`${way}: only %s, or nobody`, async (id) => {
      expect(await sent(run, { providerChain: [id] })).toEqual(SPEAKERS.includes(id) ? [HOST[id]] : [])
    })
    it(`${way}: the first in the list that can tell speakers apart`, async () => {
      expect(await sent(run, { providerChain: ['groq', 'deepgram', 'openai'] })).toEqual([HOST.deepgram])
    })
    it(`${way}: the chosen one has no key: nobody else gets it`, async () => {
      expect(await sent(run, { providerChain: ['openai'], openaiApiKey: '' })).toEqual([])
    })
  }

  // "Re-transcribe with": the name the user clicked is the choice, whatever the list says.
  it.each(Object.keys(HOST))('re-transcribe with %s: nobody else gets it', async (id) => {
    h.entry = { id: '1', filename: 'a.webm', provider: 'openai' }
    expect(await sent(() => reprocessRecording('1', WAV, id), { providerChain: ['groq', 'openai'], fallbackEnabled: true })).toEqual([HOST[id]])
    h.hosts = []
    h.entry = { id: '1', filename: 'a.webm', provider: 'conversation' }
    expect(await sent(() => reprocessRecording('1', null, id), { providerChain: ['openai'] })).toEqual(SPEAKERS.includes(id) ? [HOST[id]] : [])
    h.hosts = []
    expect(await sent(() => reprocessRecording('1', null, 'openai'), { providerChain: ['deepgram'], openaiApiKey: '' })).toEqual([])
  })

  it('writes down everyone who was asked, also when they failed, and nobody else', async () => {
    h.entry = { id: '1', filename: 'a.webm', provider: 'openai' }
    await sent(() => reprocessRecording('1', WAV), { providerChain: ['openai', 'groq', 'selfhosted'], openaiApiKey: '' })
    expect(h.noted).toEqual(['groq', 'selfhosted'])
    h.noted = []
    await sent(() => reprocessRecording('1', WAV), { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:8178' })
    expect(h.noted).toEqual(['device'])
    h.noted = []
    h.entry = { id: '1', filename: 'a.webm', provider: 'conversation' }
    await sent(() => reprocessRecording('1'), { providerChain: ['groq', 'deepgram'] })
    expect([...new Set(h.noted)]).toEqual(['deepgram'])
    h.noted = []
    await sent(() => reprocessRecording('1'), { providerChain: ['groq'] })
    expect(h.noted).toEqual([])
  })

  it('is written down before the first byte leaves, so a crash cannot hide it', async () => {
    h.entry = { id: '1', filename: 'a.webm', provider: 'openai' }
    await sent(() => reprocessRecording('1', WAV), { providerChain: ['groq'] })
    h.noted = []
    h.entry = { id: '1', filename: 'a.webm', provider: 'conversation' }
    await sent(() => reprocessRecording('1'), { providerChain: ['deepgram'] })
    expect([...new Set(h.hosts)]).toEqual([HOST.groq, HOST.deepgram])
    expect(h.unknown).toBe(0)
  })

  it('the menu lists only engines that are ready, and says which ones are turned off', () => {
    const settings = { ...ALL_KEYS, providerChain: ['deepgram', 'groq'], mistralApiKey: '' } as never
    const list = enginesToPickFrom(settings, false)
    expect(list.slice(0, 2).map((e) => [e.id, e.on])).toEqual([['deepgram', true], ['groq', true]])
    expect(list.slice(2).every((e) => !e.on)).toBe(true)
    expect(list.find((e) => e.id === 'groq')?.goesTo).toBe('Groq')
    expect(list.find((e) => e.id === 'selfhosted')?.goesTo).toContain('192.168.1.5')
    expect(enginesToPickFrom({ ...ALL_KEYS, providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:8178' } as never, false)[0].goesTo).toBeNull()
    expect(list.map((e) => e.id)).not.toContain('mistral')
    expect(list.map((e) => e.id)).not.toContain('parakeet')
    expect(enginesToPickFrom(settings, true).map((e) => e.id).sort()).toEqual([...SPEAKERS].sort())
  })

  it('says why a conversation was not sent, and what to do', async () => {
    h.settings = { ...ALL_KEYS, providerChain: ['groq'] }
    await expect(transcribeConversation(Buffer.from('a'), 'a.webm')).rejects.toThrow(/None of the providers you turned on can tell speakers apart, so nothing was sent/)
    h.settings = { ...ALL_KEYS, providerChain: ['openai'], openaiApiKey: '' }
    await expect(transcribeConversation(Buffer.from('a'), 'a.webm')).rejects.toThrow(/No OpenAI API key configured/)
    expect(getConfiguredDiarizingProvider({ ...ALL_KEYS, providerChain: ['groq'] } as never)).toBeNull()
  })

  it('has one place that reads the list, so a new way cannot forget it', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
    const readers = walk(join(__dirname, '../src/main'))
      .filter((f) => /settings\.(providerChain|fallbackEnabled)/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(/\\/g, '/').split('/src/main/')[1])
    // hotkeyManager only labels the unfinished recording with the first name. settingsManager only writes the list to the
    // file in a way that 1.6 does not misread, and sends nothing.
    expect(readers.sort()).toEqual(['dictation/hotkeyManager.ts', 'settingsManager.ts', 'stt/chosen.ts'])
  })
})
