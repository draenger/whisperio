import { describe, it, expect } from 'vitest'
import { audioStaysHere } from '../src/shared/audioStaysHere'

/** "on-device" on the bar is a promise: no provider that could get this audio is anywhere else. */
describe('audioStaysHere', () => {
  const local = { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:8178' }

  it.each(['http://127.0.0.1:8178', 'http://localhost:8080/v1', 'http://[::1]:9000'])('a server at %s is on this computer', (openaiBaseUrl) => {
    expect(audioStaysHere({ ...local, openaiBaseUrl })).toBe(true)
  })

  it.each(['http://192.168.1.10:8178', 'https://stt.example.com/v1', 'http://localhost.example.com', 'http://nas.local', 'not an address', '', undefined])(
    'a server at %s is not, or it is not sure', (openaiBaseUrl) => {
      expect(audioStaysHere({ ...local, openaiBaseUrl })).toBe(false)
    })

  it('not when the next provider could get the audio after a failure, in any order', () => {
    expect(audioStaysHere({ ...local, providerChain: ['selfhosted', 'groq'], groqApiKey: 'gsk-1' })).toBe(false)
    expect(audioStaysHere({ ...local, providerChain: ['groq', 'selfhosted'], groqApiKey: 'gsk-1' })).toBe(false)
  })

  it('a provider without a key gets nothing, but one whose key cannot be read now might', () => {
    const settings = { ...local, providerChain: ['selfhosted', 'openai'], openaiApiKey: '' }
    expect(audioStaysHere(settings)).toBe(true)
    expect(audioStaysHere({ ...settings, unreadableKeys: ['openaiApiKey'] })).toBe(false)
  })

  it('settings without a list: the one provider, and the backup when it is on', () => {
    const old = { providerChain: [], sttProvider: 'selfhosted', openaiBaseUrl: 'http://localhost:1', openaiApiKey: 'sk-1' }
    expect(audioStaysHere(old)).toBe(true)
    expect(audioStaysHere({ ...old, fallbackEnabled: true })).toBe(false)
    expect(audioStaysHere({})).toBe(false)
  })

  it.each([
    [{ cleanupAuto: true, cleanupMode: 'full', aiProvider: 'openai' }, false],
    [{ cleanupAuto: true, cleanupMode: 'light', aiProvider: 'anthropic' }, false],
    [{ cleanupAuto: true, cleanupMode: 'full', aiProvider: 'local', aiBaseUrl: 'http://127.0.0.1:11434' }, true],
    [{ cleanupAuto: true, cleanupMode: 'off', aiProvider: 'openai' }, true],
    [{ cleanupAuto: false, cleanupMode: 'full', aiProvider: 'openai' }, true]
  ])('the text goes on to automatic cleanup: %j', (cleanup, stays) => {
    expect(audioStaysHere({ ...local, ...cleanup })).toBe(stays)
  })

  it('not while the settings are unknown, and not when only cloud providers without a key are on', () => {
    expect(audioStaysHere({ ...local, settingsUnknown: 'damaged' })).toBe(false)
    expect(audioStaysHere({ providerChain: ['openai'], openaiApiKey: '' })).toBe(false)
  })
})
