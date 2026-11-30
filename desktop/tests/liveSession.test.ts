import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { startLiveSession } from '../src/renderer/audio/liveSession'

let created = 0
class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  index = ++created
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start(): void { this.state = 'recording' }
  stop(): void {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([`clip${this.index}`]) })
    this.onstop?.()
  }
}

describe('live session', () => {
  let level = -20
  const chunks: string[] = []
  const start = (transcribe: (c: ArrayBuffer) => Promise<string>) =>
    startLiveSession({
      stream: {} as MediaStream,
      mimeType: 'audio/webm',
      transcribe,
      onChunk: (t) => void chunks.push(t),
      createMeter: () => ({ read: () => level, close: () => {} })
    })
  const decode = async (c: ArrayBuffer): Promise<string> => new TextDecoder().decode(c)
  const speakThenPause = async (): Promise<void> => {
    level = -20
    await vi.advanceTimersByTimeAsync(3000)
    level = -80
    await vi.advanceTimersByTimeAsync(900)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    created = 0
    level = -20
    chunks.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('hands out chunks in order and returns the last one separately', async () => {
    const session = start(decode)
    await speakThenPause()
    level = -20
    await vi.advanceTimersByTimeAsync(1000)
    const result = await session.finish()
    expect(chunks).toEqual(['clip1'])
    expect(result).toEqual({ last: 'clip2', all: 'clip1 clip2', error: null })
  })

  it('does not transcribe a silent tail', async () => {
    const transcribe = vi.fn(decode)
    const session = start(transcribe)
    await speakThenPause()
    const result = await session.finish()
    expect(result.last).toBe('')
    expect(transcribe).toHaveBeenCalledTimes(1)
  })

  it('keeps going after a failed chunk and reports it', async () => {
    const transcribe = vi.fn(decode).mockRejectedValueOnce(new Error('offline'))
    const session = start(transcribe)
    await speakThenPause()
    level = -20
    await vi.advanceTimersByTimeAsync(1000)
    const result = await session.finish()
    expect(result.error?.message).toBe('offline')
    expect(result.last).toBe('clip2')
  })

  it('cancel drops a chunk that is still being transcribed', async () => {
    let release: (t: string) => void = () => {}
    const session = start(() => new Promise<string>((r) => (release = r)))
    await speakThenPause()
    await vi.advanceTimersByTimeAsync(0)
    session.cancel()
    release('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(chunks).toEqual([])
  })
})
