import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../src/main/apiError'
import { withOneRetry } from '../src/main/stt/retry'

describe('one more try when the provider is busy', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') }) })
  afterEach(() => { vi.useRealTimers() })

  /** How many times it was sent, and how long that took. */
  const run = async (...results: (Error | string)[]): Promise<{ sent: number; after: number; end: string }> => {
    const from = Date.now()
    const send = vi.fn(async () => { const r = results.shift()!; if (r instanceof Error) throw r; return r })
    const done = withOneRetry(send).then((t) => t, (e: Error) => e.message)
    await vi.runAllTimersAsync()
    return { end: await done, sent: send.mock.calls.length, after: Date.now() - from }
  }
  const busy = (status: number, after?: string, body = ''): Error => apiError('OpenAI', status, body, after)

  it.each([429, 500, 502, 503, 504])('sends again once after %i', async (status) => {
    expect(await run(busy(status), 'text')).toEqual({ end: 'text', sent: 2, after: 1000 })
    expect(await run(busy(status), busy(status), 'never')).toMatchObject({ end: `OpenAI API error ${status}`, sent: 2 })
  })

  it('waits as long as the provider asks, in seconds or until a date', async () => {
    expect(await run(busy(429, '3'), 'text')).toMatchObject({ sent: 2, after: 3000 })
    expect(await run(busy(503, 'Fri, 01 Jan 2027 12:00:08 GMT'), 'text')).toMatchObject({ sent: 2 })
    expect(await run(busy(429, 'soon'), 'text')).toMatchObject({ sent: 2, after: 1000 })
  })

  it('does not keep anybody waiting for long', async () => {
    expect(await run(busy(429, '60'), 'never')).toMatchObject({ sent: 1, after: 0 })
  })

  it.each([400, 401, 403, 413])('not after %i', async (status) => {
    expect((await run(busy(status), 'never')).sent).toBe(1)
  })

  it('not for an empty account, a timeout or a lost connection: the audio may have arrived', async () => {
    expect((await run(busy(429, undefined, 'insufficient_quota'), 'never')).sent).toBe(1)
    expect((await run(new Error('OpenAI transcription request timed out after 45s'), 'never')).sent).toBe(1)
    expect((await run(new Error('net::ERR_CONNECTION_RESET'), 'never')).sent).toBe(1)
  })
})
