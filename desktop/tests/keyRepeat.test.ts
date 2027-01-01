import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withoutKeyRepeat } from '../src/main/dictation/keyRepeat'

describe('a hotkey that is held down', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** Presses after these pauses; which of them counted. */
  const press = (platform: string, pauses: number[]): number[] => {
    const counted: number[] = []
    let i = 0
    const key = withoutKeyRepeat(() => counted.push(i), () => platform)
    for (const pause of pauses) { vi.advanceTimersByTime(pause); key(); i++ }
    return counted
  }
  const repeats = (n: number): number[] => Array<number>(n).fill(30)

  it.each([200, 500, 660])('counts once on Linux (first repeat after %i ms)', (first) => {
    expect(press('linux', [0, first, ...repeats(60)])).toEqual([0])
  })

  it('the next press counts, also soon after the key was let go', () => {
    expect(press('linux', [0, 500, ...repeats(10), 200])).toEqual([0, 12])
    expect(press('linux', [0, 2000, 800])).toEqual([0, 1, 2])
  })

  it.each(['win32', 'darwin'])('changes nothing on %s, which reports a held key once', (platform) => {
    expect(press(platform, [0, 50, 300])).toEqual([0, 1, 2])
  })
})
