import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** keyAccessor and keyStore together, on real files; only the OS encryption and the lock on the file are made up. */
const h = vi.hoisted(() => ({ dir: '', busyReads: 0, busyOnRead: 0 }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir },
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
    if (String(path).endsWith('provider-keys.enc.json') && (h.busyReads > 0 || (h.busyOnRead > 0 && --h.busyOnRead === 0))) {
      if (h.busyReads > 0) h.busyReads--
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    return (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)
  }
  return { ...fs, readFileSync, default: { ...fs, readFileSync } }
})

import { KEY_NOT_DELETED, setSecureStorageWarningListener, getEffectiveSettings, saveSettingsWithKeys, unreadableKeys, _resetSessionKeysForTests } from '../src/main/secure/keyAccessor'

const store = (): string => readFileSync(join(h.dir, 'provider-keys.enc.json'), 'utf-8')

beforeEach(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'whisperio-keys-'))
  h.busyReads = 0
  h.busyOnRead = 0
  _resetSessionKeysForTests()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  saveSettingsWithKeys({ openaiApiKey: 'sk-1', groqApiKey: 'gsk-1' })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(h.dir, { recursive: true, force: true })
})

describe('API keys while the file with them is held by another program', () => {
  it('a key that could not be removed is not used, says so, and is removed with the next change of any setting', () => {
    const before = store()
    const warn = vi.fn()
    setSecureStorageWarningListener(warn)
    h.busyReads = Infinity
    saveSettingsWithKeys({ openaiApiKey: '' })
    expect(warn).toHaveBeenCalledWith(KEY_NOT_DELETED)
    h.busyReads = 0
    expect(store()).toBe(before)
    expect(getEffectiveSettings().openaiApiKey).toBe('')
    saveSettingsWithKeys({ restoreClipboard: true })
    setSecureStorageWarningListener(null)
    _resetSessionKeysForTests() // restart
    expect(getEffectiveSettings()).toMatchObject({ openaiApiKey: '', groqApiKey: 'gsk-1' })
  })

  it('a key read as empty counts as unreadable even when the file is free again a moment later', () => {
    h.busyReads = 1
    const seen = getEffectiveSettings()
    expect(seen).toMatchObject({ openaiApiKey: '', groqApiKey: 'gsk-1' })
    expect(unreadableKeys(seen)).toEqual(['openaiApiKey'])
    expect(unreadableKeys(getEffectiveSettings())).toEqual([])
  })

  it('also when the file is held, free, and held again', () => {
    h.busyReads = 1
    const seen = getEffectiveSettings()
    h.busyOnRead = 3
    expect(unreadableKeys(seen)).toContain('openaiApiKey')
  })

  it('a new key is used now, and the other stored keys stay', () => {
    h.busyReads = Infinity
    saveSettingsWithKeys({ openaiApiKey: 'sk-2' })
    h.busyReads = 0
    expect(getEffectiveSettings()).toMatchObject({ openaiApiKey: 'sk-2', groqApiKey: 'gsk-1' })
    _resetSessionKeysForTests()
    expect(getEffectiveSettings()).toMatchObject({ openaiApiKey: 'sk-1', groqApiKey: 'gsk-1' })
  })

  it('a key typed later wins over the one that could not be stored', () => {
    h.busyReads = Infinity
    saveSettingsWithKeys({ openaiApiKey: 'sk-2' })
    expect(unreadableKeys(getEffectiveSettings())).not.toContain('openaiApiKey') // shown, so not unreadable
    h.busyReads = 0
    saveSettingsWithKeys({ openaiApiKey: 'sk-3' })
    _resetSessionKeysForTests()
    expect(getEffectiveSettings().openaiApiKey).toBe('sk-3')
  })

  it('a damaged file is left alone by other settings, and does not stop a new key from being stored', () => {
    const file = join(h.dir, 'provider-keys.enc.json')
    writeFileSync(file, store().slice(0, 30))
    saveSettingsWithKeys({ restoreClipboard: true })
    expect(store()).toHaveLength(30)
    saveSettingsWithKeys({ openaiApiKey: 'sk-2' })
    _resetSessionKeysForTests()
    expect(getEffectiveSettings().openaiApiKey).toBe('sk-2')
  })

  it('a new key that could not be stored is stored with the next change of any setting', () => {
    h.busyReads = Infinity
    saveSettingsWithKeys({ openaiApiKey: 'sk-2' })
    h.busyReads = 0
    saveSettingsWithKeys({ restoreClipboard: true })
    _resetSessionKeysForTests() // restart
    expect(getEffectiveSettings()).toMatchObject({ openaiApiKey: 'sk-2', groqApiKey: 'gsk-1', restoreClipboard: true })
    expect(readFileSync(join(h.dir, 'settings.json'), 'utf-8')).not.toContain('sk-2')
  })
})
