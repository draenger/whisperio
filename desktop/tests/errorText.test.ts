import { describe, it, expect } from 'vitest'
import { friendlyError } from '../src/shared/errorText'

describe('friendlyError', () => {
  it.each([
    ["Error invoking remote method 'dictation:transcribe': Error: No OpenAI API key configured. Open Settings to set it.", 'No OpenAI API key configured. Open Settings to set it.'],
    ['OpenAI API error 401', 'OpenAI did not accept the API key. Check it in Settings, Providers.'],
    ["Error invoking remote method 'dictation:transcribe': Error: ElevenLabs API error 500", 'ElevenLabs has a problem right now. Try again later. (error 500)'],
    ['OpenAI API error 429: insufficient_quota', 'Your OpenAI account has no credit left.'],
    ['Groq API error 429', 'Too many requests to Groq at once. Wait a moment and try again.'],
    ['Deepgram API error 413', 'The recording is too long for Deepgram.'],
    ['Mistral API error 400', 'Mistral could not process this recording. (error 400)'],
    ['net::ERR_INTERNET_DISCONNECTED', 'Could not reach the provider. Check your connection, or the address of your own server.'],
    ['Silent — not transcribed', 'Silent — not transcribed'],
    ['', '']
  ])('%s', (raw, text) => expect(friendlyError(raw)).toBe(text))
})
