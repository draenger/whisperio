import { describe, expect, it } from 'vitest'
import { shortReason } from '../src/shared/errorText'

describe('why there is no text, in one line of the bar', () => {
  it.each([
    ['OpenAI API error 401: bad key', 'OpenAI did not accept the key'],
    ['Self-hosted API error 500', 'Your server has a problem right now'],
    ['Self-hosted API error 404', 'No speech to text at the address of your server'],
    ['Groq API error 429 insufficient_quota', 'No credit left at Groq'],
    ['No Mistral API key configured. Open Settings to set it.', 'No key for Mistral'],
    ['net::ERR_INTERNET_DISCONNECTED', 'Could not reach the provider'],
    ['Self-hosted transcription request timed out after 120s', 'Your server did not answer in time'],
    ['Failed to parse transcription response (HTTP 200)', 'What came back was not a transcription'],
    ['Self-hosted transcription response contained no text (HTTP 200)', 'What came back was not a transcription'],
    ['something nobody knows', '']
  ])('%s', (raw, short) => {
    expect(shortReason(new Error(raw))).toBe(short)
    expect(short.length).toBeLessThan(50)
  })
})
