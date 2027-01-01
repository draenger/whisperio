import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Somebody goes back from this version to 1.6, which reads the same settings.json. 1.6 does not know the on-device model,
 * nor the mark of damaged settings, and takes OpenAI in both cases when an OpenAI key is stored.
 */
const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }))

const file = (): string => join(h.dir, 'settings.json')
const onDisk = (): Record<string, unknown> => JSON.parse(readFileSync(file(), 'utf-8'))
/** The app as it is after a start. */
async function start(): Promise<typeof import('../src/main/settingsManager')> {
  vi.resetModules()
  return import('../src/main/settingsManager')
}

/** How 1.6.2 and 1.6.3 choose who gets a dictation, and a conversation (transcribe.ts). Here every cloud provider has a key. */
const CLOUD = ['openai', 'elevenlabs', 'replicate', 'groq', 'deepgram', 'assemblyai', 'mistral']
function sentBy16(): string[] {
  const s = onDisk() as { providerChain?: string[]; sttProvider?: string; openaiBaseUrl?: string }
  const chain = s.providerChain?.length ? s.providerChain : [s.sttProvider || 'openai']
  const configured = chain.filter((p) => CLOUD.includes(p) || (p === 'selfhosted' && !!s.openaiBaseUrl?.trim()))
  return (configured.length ? configured : [chain[0]])
    .filter((p) => p !== 'selfhosted' || !!s.openaiBaseUrl?.trim()) // without an address it stops with an error
    .map((p) => (p === 'selfhosted' ? s.openaiBaseUrl! : CLOUD.includes(p) ? p : 'openai')) // it takes what it does not know for OpenAI
}
/** 1.6 writes back everything it has read, also what it does not know. */
const saveBy16 = (changes: object): void => writeFileSync(file(), JSON.stringify({ ...onDisk(), ...changes }))

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'whisperio-older-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(h.dir, { recursive: true, force: true })
})

describe('going back to 1.6', () => {
  const only = { providerChain: ['parakeet' as const], experimentalParakeet: true, openaiBaseUrl: 'https://my-server.example/v1' }

  it('the rule of 1.6 in this test does send what it does not know to OpenAI', () => {
    writeFileSync(file(), JSON.stringify({ providerChain: ['parakeet'] }))
    expect(sentBy16()).toEqual(['openai'])
  })

  it('who used only the on-device model sends nothing, and finds everything again in this version', async () => {
    expect((await start()).saveSettings(only)).toMatchObject(only)
    expect(sentBy16()).toEqual([])
    const again = (await start()).loadSettings()
    expect(again).toMatchObject(only)
    expect(Object.keys(again)).not.toContain('thisVersion')

    saveBy16({ theme: 'light' })
    expect((await start()).loadSettings()).toMatchObject({ ...only, theme: 'light' })
  })

  it('a provider that was turned on next to it is the one 1.6 uses, and the order comes back', async () => {
    const app = await start()
    app.saveSettings({ ...only, providerChain: ['groq', 'parakeet', 'selfhosted'] })
    expect(sentBy16()).toEqual(['groq', only.openaiBaseUrl])
    expect((await start()).loadSettings()).toMatchObject({ ...only, providerChain: ['groq', 'parakeet', 'selfhosted'] })
  })

  it('what was chosen in 1.6 counts here too', async () => {
    (await start()).saveSettings(only)
    saveBy16({ providerChain: ['groq'] })
    const app = await start()
    expect(app.loadSettings().providerChain).toEqual(['groq'])
    app.saveSettings({ theme: 'light' })
    expect(onDisk()).toMatchObject({ providerChain: ['groq'] })
    expect(onDisk()).not.toHaveProperty('thisVersion')
  })

  it('damaged settings that nobody has confirmed do not become OpenAI', async () => {
    writeFileSync(file(), '{"providerChain":["gr')
    expect((await start()).loadSettings().settingsUnknown).toBe('damaged')
    expect(sentBy16()).toEqual([])
    const app = await start()
    expect(app.loadSettings()).toMatchObject({ settingsUnknown: 'damaged', providerChain: ['openai'] })
    app.saveSettings({ settingsUnknown: null })
    expect(onDisk()).toMatchObject({ providerChain: ['openai'] })
    expect(onDisk()).not.toHaveProperty('thisVersion')
  })

  it.each([
    ['the on-device model', only],
    ['damaged settings', { providerChain: ['openai'], openaiBaseUrl: '', settingsUnknown: 'damaged' }]
  ])('a file with %s, written before this rule, is written again at the start', async (_, before) => {
    writeFileSync(file(), JSON.stringify(before))
    const app = await start()
    app.writeForOlderVersions()
    expect(sentBy16()).toEqual([])
    expect((await start()).loadSettings()).toMatchObject(before)
  })

  it('no other file is touched at the start', async () => {
    const app = await start()
    app.writeForOlderVersions()
    expect(existsSync(file())).toBe(false)
    writeFileSync(file(), '{"providerChain":["openai"]}')
    app.writeForOlderVersions()
    expect(readFileSync(file(), 'utf-8')).toBe('{"providerChain":["openai"]}')
  })

  it.each([[['openai']], [['selfhosted']], [['deepgram', 'openai']]])('%j is written as it is', async (providerChain) => {
    const app = await start()
    app.saveSettings({ providerChain: providerChain as ('openai')[], openaiBaseUrl: 'http://127.0.0.1:8178' })
    expect(onDisk()).toMatchObject({ providerChain, openaiBaseUrl: 'http://127.0.0.1:8178' })
    expect(onDisk()).not.toHaveProperty('thisVersion')
  })
})
