import { describe, expect, it, vi } from 'vitest'
import { keyFromWindow, keysFromWindow, settingsFromWindow, withoutKeys } from '../src/main/secure/keysForWindows'
import { isSavedKey, savedEnding } from '../src/shared/savedKey'
import { PROVIDER_KEY_FIELDS } from '../src/shared/providerKeyFields'

const KEY = 'sk-proj-0123456789abcdWXYZ'
const all = Object.fromEntries(PROVIDER_KEY_FIELDS.map((f) => [f, `${KEY.slice(0, -4)}${f.slice(0, 4)}`]))
const stored = (over: object = {}) => () => ({ ...all, ...over }) as never

describe('what the windows get of the API keys', () => {
  it('no key at all, only how each one ends', () => {
    const shown = withoutKeys({ ...all, theme: 'dark' }) as Record<string, string>
    for (const f of PROVIDER_KEY_FIELDS) {
      expect(isSavedKey(shown[f]), f).toBe(true)
      expect(savedEnding(shown[f])).toBe(f.slice(0, 4))
    }
    expect(JSON.stringify(shown)).not.toContain('0123456789')
    expect(shown.theme).toBe('dark')
  })

  it('a missing key stays missing, and a short one does not show its end', () => {
    expect(withoutKeys({ openaiApiKey: '', groqApiKey: '  ' })).toEqual({ openaiApiKey: '', groqApiKey: '' })
    expect(withoutKeys({ whisperModel: 'm' })).toEqual({ whisperModel: 'm' })
    const short = withoutKeys({ sttApiKey: 'hunter2' }).sttApiKey
    expect([isSavedKey(short), savedEnding(short)]).toEqual([true, ''])
    expect(short).not.toContain('ter2')
  })
})

describe('what comes back from a window', () => {
  const shown = withoutKeys(all) as Record<string, string>

  it('a stored key that comes back is not touched; a typed one and a removed one are', () => {
    const read = vi.fn(stored())
    expect(settingsFromWindow({ ...shown, groqApiKey: 'gsk-typed', mistralApiKey: '', theme: 'light' }, read)).toEqual({ groqApiKey: 'gsk-typed', mistralApiKey: '', theme: 'light' })
    expect(read).not.toHaveBeenCalled()
  })

  it('the OpenAI key may be used for an own AI server, and no key goes into any other field', () => {
    expect(settingsFromWindow({ aiServerKey: shown.openaiApiKey }, stored())).toEqual({ aiServerKey: all.openaiApiKey })
    expect(settingsFromWindow({ aiServerKey: shown.anthropicApiKey, sttApiKey: shown.openaiApiKey }, stored())).toEqual({})
    expect(settingsFromWindow({ aiServerKey: shown.openaiApiKey }, stored({ openaiApiKey: '' }))).toEqual({})
  })

  it('checking a key uses the stored one, or the one that was just typed', () => {
    expect(keyFromWindow(shown.groqApiKey, 'groqApiKey', stored())).toBe(all.groqApiKey)
    expect(keyFromWindow('gsk-typed', 'groqApiKey', stored())).toBe('gsk-typed')
    expect(keyFromWindow(shown.openaiApiKey, 'groqApiKey', stored())).toBe('') // never to another provider
    expect(keyFromWindow(undefined, 'groqApiKey', stored())).toBe('')
  })

  it('the states of all providers need one look at the stored keys', () => {
    const read = vi.fn(stored())
    expect(keysFromWindow({ openai: shown.openaiApiKey, groq: shown.groqApiKey, mistral: 'typed', selfhosted: 'http://nas' }, read))
      .toEqual({ openai: all.openaiApiKey, groq: all.groqApiKey, mistral: 'typed', selfhosted: 'http://nas' })
    expect(read).toHaveBeenCalledTimes(1)
    expect(keysFromWindow(null, read)).toEqual({})
  })
})
