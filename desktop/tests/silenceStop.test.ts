import { describe, expect, it, vi } from 'vitest'
import { FRAME_MS, watchForSilence } from '../src/renderer/audio/silenceStop'

/** `seconds` of sound around a loudness, always the same "random" way. */
let seed = 1
const random = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const sound = (seconds: number, db: number, spread = 3): number[] =>
  Array.from({ length: Math.round((seconds * 1000) / FRAME_MS) }, () => db + (random() - 0.5) * 2 * spread)
/** Words of 0.4 s with gaps of 0.15 s, as people speak. */
const speech = (seconds: number, db: number, room: number): number[] =>
  Array.from({ length: Math.round(seconds / 0.55) }, () => [...sound(0.4, db, 5), ...sound(0.15, room)]).flat()

/** After how many seconds it stopped, or null. */
function stopsAfter(seconds: number, ...parts: number[][]): number | null {
  let stopped = false
  const watch = watchForSilence(seconds, () => { stopped = true })
  let frames = 0
  for (const frame of parts.flat()) {
    watch([frame])
    frames++
    if (stopped) return (frames * FRAME_MS) / 1000
  }
  return null
}

describe('ending a dictation after silence', () => {
  it.each([['a quiet room', -62, -28], ['a loud room', -42, -18], ['a quiet voice', -68, -45], ['a microphone that cuts the noise', -Infinity, -30]])('%s: stops the chosen time after the last word', (_n, room, voice) => {
    const end = stopsAfter(3, speech(6, voice, room), sound(10, room))
    expect(end).toBeGreaterThanOrEqual(8.5)
    expect(end).toBeLessThan(10.5)
  })

  it('a pause shorter than that does not stop it, and the time starts again', () => {
    expect(stopsAfter(3, speech(5, -28, -60), sound(2.5, -60), speech(5, -28, -60), sound(2.5, -60), speech(3, -28, -60))).toBeNull()
  })

  it('waits for the first word, however long', () => {
    expect(stopsAfter(3, sound(60, -60))).toBeNull()
  })

  it('does not stop in the middle of a long talk, or when the voice gets quieter', () => {
    expect(stopsAfter(3, speech(120, -28, -60))).toBeNull()
    expect(stopsAfter(3, speech(10, -22, -62), speech(20, -38, -62))).toBeNull()
  })

  it('in doubt goes on: music as loud as the voice', () => {
    expect(stopsAfter(3, speech(5, -28, -33), sound(20, -33))).toBeNull()
  })

  it('a click when the microphone opens is not a voice', () => {
    expect(stopsAfter(3, sound(0.2, -5), sound(30, -60))).toBeNull()
  })

  it.each([['a door', [-4, -6, -12, -20, -30]], ['a cough', [-8, -6, -8, -10, -14, -18, -24, -30]], ['two knocks', [-5, -15, -60, -60, -60, -60, -5, -15]]])('%s before the first word is not a voice', (_n, noise) => {
    expect(stopsAfter(3, sound(1.2, -60), noise, sound(30, -60))).toBeNull()
    const end = stopsAfter(3, sound(1.2, -60), noise, sound(8, -60), speech(6, -28, -60), sound(10, -60))
    expect(end).toBeGreaterThanOrEqual(17.5)
  })

  it('a loud bang does not turn a quiet voice into silence', () => {
    expect(stopsAfter(3, speech(5, -46, -64), [-2, -2, -4, -8, -14, -20], speech(20, -46, -64))).toBeNull()
  })

  it('says how many seconds are left, and takes it back when somebody speaks', () => {
    const left: (number | null)[] = []
    const watch = watchForSilence(5, () => {}, (n) => left.push(n))
    watch([...speech(5, -28, -60), ...sound(3.5, -60)])
    expect(left).toEqual([2])
    watch(speech(3, -28, -60))
    expect(left).toEqual([2, null])
    watch(sound(6, -60))
    expect(left).toEqual([2, null, 2, 1])
  })

  it('works with the longest choice too, and tells only once', () => {
    const end = stopsAfter(30, speech(4, -28, -60), sound(60, -60))
    expect(end).toBeGreaterThanOrEqual(33)
    expect(end).toBeLessThan(37)
    const told = vi.fn()
    const watch = watchForSilence(3, told)
    watch([...speech(4, -28, -60), ...sound(60, -60)])
    expect(told).toHaveBeenCalledTimes(1)
  })
})
