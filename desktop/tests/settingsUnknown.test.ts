import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * settings.json that cannot be read is "unknown", not "default": the default provider is OpenAI, and a stored OpenAI key
 * is not a choice. Real files; only the OS encryption, the lock on the file and the network are made up.
 */
const h = vi.hoisted(() => ({ dir: '', busy: false, request: vi.fn(() => { throw new Error('the network was used') }) }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.0', isPackaged: false },
  net: { request: h.request, fetch: h.request },
  Notification: class { static isSupported = (): boolean => false; show = vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from('v11' + Buffer.from(s).toString('hex')),
    decryptString: (b: Buffer) => Buffer.from(b.toString().slice(3), 'hex').toString()
  }
}))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const readFileSync = (path: string, ...rest: unknown[]): unknown => {
    if (h.busy && String(path).endsWith('settings.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)
  }
  return { ...fs, readFileSync, default: { ...fs, readFileSync } }
})

/** The app as it is after a start: nothing is remembered from before. */
async function start() {
  vi.resetModules()
  const manager = await import('../src/main/settingsManager')
  manager.setSleepSyncForTests(() => {})
  return {
    ...manager, ...(await import('../src/main/secure/keyAccessor')), ...(await import('../src/main/transcribe')),
    ...(await import('../src/main/daySummary')), ...(await import('../src/main/templateWriter'))
  }
}
type App = Awaited<ReturnType<typeof start>>

const file = (): string => join(h.dir, 'settings.json')
/** Without it, each of the other signs of an earlier start has to do on its own. */
const removeKeys = (): void => rmSync(join(h.dir, 'provider-keys.enc.json'))
const audio = Buffer.alloc(4000)

async function expectNothingSent(app: App, why: string): Promise<void> {
  await expect(app.transcribeAudio(audio, 'audio.webm')).rejects.toThrow(why)
  await expect(app.transcribeConversation(audio, 'audio.webm')).rejects.toThrow(why)
  await expect(app.cleanupOnDemand('some text', {})).rejects.toThrow(why)
  await expect(app.rewriteClipboardForCommand('some text', 'shorter')).rejects.toThrow(why)
  expect(await app.summarizeDay('2026-12-01')).toMatchObject({ status: 'error', message: expect.stringContaining(why) })
  expect(await app.sortDay('2026-12-01')).toMatchObject({ status: 'error', message: expect.stringContaining(why) })
  expect(await app.writeTemplate('shorter', 'OpenAI')).toMatchObject({ ok: false, message: expect.stringContaining(why) })
  expect(h.request).not.toHaveBeenCalled()
}

beforeEach(async () => {
  h.dir = mkdtempSync(join(tmpdir(), 'whisperio-settings-'))
  h.busy = false
  h.request.mockClear()
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {})
  // Somebody who dictates with Groq, and has an old OpenAI key that is not turned on.
  ;(await start()).saveSettingsWithKeys({ providerChain: ['groq'], openaiApiKey: 'sk-1', groqApiKey: 'gsk-1' })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(h.dir, { recursive: true, force: true })
})

describe('settings that cannot be read', () => {
  it('the first start, without a file, has the defaults', async () => {
    for (const name of readdirSync(h.dir)) rmSync(join(h.dir, name))
    const settings = (await start()).getEffectiveSettings()
    expect(settings.providerChain).toEqual(['openai'])
    expect(settings.settingsUnknown).toBeUndefined()
  })

  it('held by another program later: what was read last stays in force, and is not written', async () => {
    const app = await start()
    app.loadSettings()
    const before = readFileSync(file(), 'utf-8')
    h.busy = true
    expect(app.getEffectiveSettings()).toMatchObject({ providerChain: ['groq'], groqApiKey: 'gsk-1' })
    expect(() => app.saveSettingsWithKeys({ restoreClipboard: true })).toThrow(/refusing to overwrite/)
    h.busy = false
    expect(readFileSync(file(), 'utf-8')).toBe(before)
  })

  it('held right after a save: the saved choice is in force, not the one before it', async () => {
    const app = await start()
    app.saveSettingsWithKeys({ providerChain: ['deepgram'] })
    h.busy = true
    expect(app.getEffectiveSettings().providerChain).toEqual(['deepgram'])
  })

  it('held since the start: nothing is sent, and it works once the file is free', async () => {
    const app = await start()
    h.busy = true
    await expectNothingSent(app, 'cannot be read right now, so nothing was sent')
    expect(() => app.getEffectiveSettings('show')).toThrow('cannot be read') // Settings offer "Retry", not the defaults
    h.busy = false
    expect(app.getEffectiveSettings().providerChain).toEqual(['groq'])
  })

  it('damaged at the start: a copy is kept, and nothing is sent until the person confirms the settings', async () => {
    writeFileSync(file(), '{"providerChain":["gr')
    await expectNothingSent(await start(), 'was damaged or is missing, so nothing was sent')
    const copy = readdirSync(h.dir).find((n) => n.startsWith('settings.corrupt-'))!
    expect(readFileSync(join(h.dir, copy), 'utf-8')).toBe('{"providerChain":["gr')

    const app = await start() // also after a restart
    await expectNothingSent(app, 'was damaged or is missing, so nothing was sent')
    expect(app.getEffectiveSettings('show').settingsUnknown).toBe('damaged')
    app.saveSettingsWithKeys({ providerChain: ['groq'] })
    expect(() => app.getEffectiveSettings()).toThrow('damaged')
    app.saveSettingsWithKeys({ settingsUnknown: null })
    expect(app.getEffectiveSettings()).toMatchObject({ providerChain: ['groq'], groqApiKey: 'gsk-1' })
    expect(readFileSync(file(), 'utf-8')).not.toContain('settingsUnknown')
  })

  it('damaged while the app runs: a copy is kept, and the file is written again from what was read last', async () => {
    const app = await start()
    app.loadSettings()
    writeFileSync(file(), '')
    expect(app.getEffectiveSettings().providerChain).toEqual(['groq'])
    expect(readdirSync(h.dir).some((n) => n.startsWith('settings.corrupt-'))).toBe(true)
    expect(existsSync(file())).toBe(true)
    expect((await start()).getEffectiveSettings().providerChain).toEqual(['groq'])
  })

  it('deleted while the app runs: what was read last stays in force, also after a restart', async () => {
    const app = await start()
    app.loadSettings()
    removeKeys()
    rmSync(file())
    expect(app.getEffectiveSettings().providerChain).toEqual(['groq'])
    expect((await start()).getEffectiveSettings().providerChain).toEqual(['groq'])
  })

  it('killed after a damaged file was moved away, before the new one was written: still not a first start', async () => {
    renameSync(file(), join(h.dir, 'settings.corrupt-1.json'))
    removeKeys()
    await expectNothingSent(await start(), 'was damaged or is missing, so nothing was sent')
  })

  it('held since the start and then gone: still not a first start', async () => {
    const app = await start()
    h.busy = true
    expect(app.loadSettings().settingsUnknown).toBe('unreadable')
    rmSync(file())
    removeKeys()
    h.busy = false
    await expectNothingSent(app, 'was damaged or is missing, so nothing was sent')
  })

  it('missing at the start, with stored API keys: not a first start', async () => {
    rmSync(file())
    await expectNothingSent(await start(), 'was damaged or is missing, so nothing was sent')
  })
})
