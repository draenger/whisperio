// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loudness, watchLevel } from '../src/renderer/audio/level'

const tone = (amplitude: number): Float32Array => Float32Array.from({ length: 2048 }, (_, i) => amplitude * Math.sin(i / 5))

describe('sound level', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('is 0 in silence, 1 for a loud voice, and in between grows with the sound', () => {
    expect(loudness(new Float32Array(2048))).toBe(0)
    expect(loudness(new Float32Array(0))).toBe(0)
    expect(loudness(tone(0.0005))).toBe(0)
    expect(loudness(tone(0.9))).toBe(1)
    const [low, high] = [loudness(tone(0.01)), loudness(tone(0.05))]
    expect(low).toBeGreaterThan(0.1)
    expect(high).toBeGreaterThan(low)
    expect(high).toBeLessThan(1)
  })

  it('listens to the stream it is given, plays nothing and stops when told', () => {
    vi.useFakeTimers()
    const close = vi.fn(async () => {}), connect = vi.fn(), made: unknown[] = []
    vi.stubGlobal('AudioContext', class {
      constructor(o: unknown) { made.push(o) }
      close = close
      createAnalyser = (): object => ({ fftSize: 0, getFloatTimeDomainData: (a: Float32Array) => a.set(tone(0.9)) })
      createMediaStreamSource = (stream: unknown): object => { made.push(stream); return { connect } }
    })
    const stream = {} as MediaStream
    const report = vi.fn()
    const stop = watchLevel(stream, report)
    expect(made).toEqual([{ sinkId: { type: 'none' } }, stream])
    vi.advanceTimersByTime(1000)
    expect(report).toHaveBeenCalledTimes(10)
    expect(report).toHaveBeenLastCalledWith(1)
    stop()
    vi.advanceTimersByTime(1000)
    expect(report).toHaveBeenCalledTimes(10)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a failure does not touch the recording', () => {
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('no audio') } })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => watchLevel({} as MediaStream, () => {})()).not.toThrow()
  })
})
