import { describe, expect, it } from 'vitest'
import { addPlace, audioTrailText, placeOf } from '../src/shared/audioTrail'

describe('where the audio went', () => {
  it.each([
    [undefined, 'Not known'],
    [[], 'Not sent anywhere yet'],
    [['device'], 'Stayed on this computer'],
    [['device', 'groq', 'selfhosted'], 'Sent to GROQ, your own server']
  ])('%j reads as "%s"', (trail, text) => {
    expect(audioTrailText(trail as string[] | undefined, (id) => id.toUpperCase())).toBe(text)
  })

  it('"this computer" is only an address on this computer', () => {
    expect(placeOf('selfhosted', { openaiBaseUrl: 'http://localhost:8178' })).toBe('device')
    expect(placeOf('selfhosted', { openaiBaseUrl: 'http://192.168.1.5:9000' })).toBe('selfhosted')
    expect(placeOf('parakeet', {})).toBe('device')
    expect(placeOf('openai', { openaiBaseUrl: 'http://localhost:8178' })).toBe('openai')
  })

  it('an unknown past stays unknown until the audio leaves for certain', () => {
    expect(addPlace(undefined, 'device')).toBeUndefined()
    expect(addPlace(undefined, 'groq')).toEqual(['groq'])
  })
})
