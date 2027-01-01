import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('what is known about the keys', () => {
  let k: typeof import('../src/main/keyStates')
  const settings = (over: object): never => over as never
  beforeEach(async () => { vi.resetModules(); k = await import('../src/main/keyStates') })

  it('a key from before the start is known, a pasted one is new until the provider answers', () => {
    k.rememberKnownKeys(settings({ openaiApiKey: 'old' }))
    k.rememberKnownKeys(settings({ openaiApiKey: 'old', groqApiKey: 'pasted' }))
    expect(k.keyStates({ openai: 'old', groq: 'pasted', mistral: '' })).toEqual({ openai: 'known', groq: 'new' })
    k.noteKeyAnswer('groq', 'pasted', 'accepted')
    expect(k.keyStates({ groq: 'pasted' })).toEqual({ groq: 'accepted' })
    expect(k.keyStates({ groq: 'pasted!' })).toEqual({ groq: 'new' })
  })

  it('a dictation tells as much as the check', () => {
    const told = vi.fn()
    k.setKeyStateListener(told)
    const st = settings({ openaiApiKey: 'old', assemblyaiApiKey: 'a' })
    k.rememberKnownKeys(st)
    k.noteTranscriptionAnswer(st, 'openai', new Error('OpenAI API error 401'))
    k.noteTranscriptionAnswer(st, 'assemblyai', new Error('AssemblyAI upload error 401'))
    expect(k.keyStates({ openai: 'old', assemblyai: 'a' })).toEqual({ openai: 'refused', assemblyai: 'refused' })
    k.noteTranscriptionAnswer(st, 'openai')
    k.noteTranscriptionAnswer(st, 'openai')
    expect(k.keyStates({ openai: 'old' })).toEqual({ openai: 'accepted' })
    expect(told).toHaveBeenCalledTimes(3)
  })

  it.each(['OpenAI API error 401: insufficient_quota', 'OpenAI API error 429', 'OpenAI API error 500', 'net::ERR_INTERNET_DISCONNECTED'])('"%s" says nothing about the key', (message) => {
    const st = settings({ openaiApiKey: 'old' })
    k.rememberKnownKeys(st)
    k.noteTranscriptionAnswer(st, 'openai', new Error(message))
    expect(k.keyStates({ openai: 'old' })).toEqual({ openai: 'known' })
  })

  it('a pasted key that nobody accepted is not known after the next start either', async () => {
    k.rememberKnownKeys(settings({ openaiApiKey: 'old' }))
    const now = settings({ openaiApiKey: 'old', groqApiKey: 'wrong', mistralApiKey: 'good', deepgramApiKey: 'new' })
    k.noteKeyAnswer('groq', 'wrong', 'refused')
    k.noteKeyAnswer('mistral', 'good', 'accepted')
    k.noteKeyAnswer('openai', 'old', 'refused') // it was in use: no first steps again because of one refusal
    const unchecked = k.uncheckedKeys(now)
    expect(unchecked).toEqual(['groq', 'deepgram'])
    vi.resetModules()
    k = await import('../src/main/keyStates')
    k.rememberKnownKeys(settings({ ...(now as object), uncheckedKeys: unchecked }))
    expect(k.keyStates({ openai: 'old', groq: 'wrong', mistral: 'good', deepgram: 'new' })).toEqual({ openai: 'known', groq: 'new', mistral: 'known', deepgram: 'new' })
    expect(k.uncheckedKeys(now)).toEqual(['groq', 'deepgram'])
    k.noteKeyAnswer('groq', 'wrong', 'accepted')
    expect(k.uncheckedKeys(now)).toEqual(['deepgram'])
  })

  it('takes nothing odd from the window', () => {
    expect(k.keyStates(null)).toEqual({})
    expect(k.keyStates({ openai: 5, __proto__: { groq: 'x' }, other: 'y' })).toEqual({ groq: 'new' })
    k.noteKeyAnswer('constructor', 'x', 'accepted')
    k.noteKeyAnswer('openai', undefined, 'accepted')
    expect(k.keyStates({ openai: 'undefined' })).toEqual({ openai: 'new' })
  })
})
