import { describe, expect, it } from 'vitest'
import { audioSpace, MAX_AUDIO_BYTES } from '../src/shared/retention'

const GB = 1024 ** 3
const rec = (size: number, over: object = {}): { provider: string; status: string; transcription?: string; size: number } =>
  ({ provider: 'openai', status: 'completed', transcription: 'text', size, ...over })

describe('the space that recordings take', () => {
  it('counts dictations and conversations apart, and what has no text yet', () => {
    expect(audioSpace([rec(3), rec(4, { provider: 'conversation' }), rec(5, { status: 'failed' }), rec(6, { transcription: ' ' }), rec(7, { provider: 'conversation', status: 'pending', transcription: undefined })]))
      .toEqual({ dictations: 14, conversations: 11, waiting: 18, crowded: false })
    expect(audioSpace([])).toEqual({ dictations: 0, conversations: 0, waiting: 0, crowded: false })
  })

  it('warns when recordings without a text take more than half of the room', () => {
    expect(MAX_AUDIO_BYTES).toBe(2 * GB)
    expect(audioSpace([rec(1.9 * GB), rec(0.1 * GB, { status: 'failed' })]).crowded).toBe(false)
    expect(audioSpace([rec(0.1 * GB), rec(1.1 * GB, { status: 'failed' })]).crowded).toBe(true)
  })
})
