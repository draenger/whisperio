import { describe, it, expect } from 'vitest'
import { friendlyError } from '../src/shared/errorText'
import { apiError } from '../src/main/apiError'

describe('friendlyError', () => {
  it.each([
    ["Error invoking remote method 'dictation:transcribe': Error: No OpenAI API key configured. Open Settings to set it.", 'No OpenAI API key configured. Open Settings to set it.'],
    ['OpenAI API error 401', 'OpenAI did not accept the API key. Check it in Settings, Providers.'],
    ["Error invoking remote method 'dictation:transcribe': Error: ElevenLabs API error 500", 'ElevenLabs has a problem right now. Try again later. (error 500)'],
    ['OpenAI API error 429: insufficient_quota', 'Your OpenAI account has no credit left.'],
    ['OpenAI API error 403', 'OpenAI refused access. Check what your API key and account are allowed to do.'],
    ['ElevenLabs API error 401: insufficient_quota', 'Your ElevenLabs account has no credit left.'],
    ['Self-hosted transcription request timed out after 45s', 'Your server did not answer in time. Try again.'],
    ['Self-hosted API error 401', 'Your server did not accept the key, or it needs one. Check it in Settings, Providers.'],
    ['Self-hosted API error 404', 'Your server has no speech to text at this address. Most servers need /v1 at the end; whisper-server needs the address without it. Check it in Settings, Providers.'],
    ['Blocked redirect: redirect to a different server (http://a:1 -> http://a:2) refused', 'The server sent the request on to another address. Whisperio did not follow, so your key and your voice stayed with the server you chose. Check its address in Settings, Providers.'],
    ['Failed to parse transcription response (HTTP 200)', 'The provider sent an answer that Whisperio cannot read. Try again later.'],
    ['The local model needs WAV audio, which is not available for this clip', 'This recording could not be prepared for the local model. Try Transcribe again. If it is very long, cut it into parts, or use a cloud provider.'],
    ['Groq API error 429', 'Too many requests to Groq at once. Wait a moment and try again.'],
    ['Deepgram API error 413', 'The recording is too long for Deepgram.'],
    ['Mistral API error 400', 'Mistral could not process this recording. (error 400)'],
    ['net::ERR_INTERNET_DISCONNECTED', 'Could not reach the provider. Check your connection, or the address of your own server.'],
    ['Silent — not transcribed', 'Silent — not transcribed'],
    ["Cannot read properties of undefined (reading 'text')", 'Something went wrong inside Whisperio. Try again.'],
    ["Error invoking remote method 'x': TypeError: foo.bar is not a function", 'Something went wrong inside Whisperio. Try again.'],
    ['x is not defined', 'Something went wrong inside Whisperio. Try again.'],
    ['OpenAI API error 401; Groq API error 429', 'OpenAI did not accept the API key. Check it in Settings, Providers. Too many requests to Groq at once. Wait a moment and try again.'],
    ['OpenAI API error 429: insufficient_quota\nSelf-hosted API error 500', 'Your OpenAI account has no credit left. Your server reported an error. Check that it runs and that its model is loaded. (error 500)'],
    ['', '']
  ])('%s', (raw, text) => expect(friendlyError(raw)).toBe(text))
})

describe('apiError', () => {
  it('says that the account is empty, and nothing else from the provider', () => {
    const body = '{"error":{"message":"Key sk-secret: You exceeded your current quota","code":"insufficient_quota"}}'
    expect(apiError('OpenAI', 429, body).message).toBe('OpenAI API error 429: insufficient_quota')
    expect(apiError('ElevenLabs', 401, '{"detail":{"status":"quota_exceeded"}}').message).toBe('ElevenLabs API error 401: insufficient_quota')
    expect(apiError('OpenAI', 429, 'slow down, sk-secret').message).toBe('OpenAI API error 429')
  })
})
