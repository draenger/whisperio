import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PageSaver, type SaveState } from '../src/renderer/components/recordings/pageSaver'

/** A disk that takes its time, and refuses like savePage() in recordingStore.ts. */
function disk(text = ''): { text: string; writes: string[]; broken: boolean; save: (t: string, base: string) => Promise<'saved' | 'changed'> } {
  const d = {
    text, writes: [] as string[], broken: false,
    save: (t: string, base: string) => new Promise<'saved' | 'changed'>((done, fail) => setTimeout(() => {
      if (d.broken) return fail(new Error('full'))
      if (d.text !== base && d.text !== t) return done('changed')
      d.text = t
      d.writes.push(t)
      done('saved')
    }, 20))
  }
  return d
}

describe('PageSaver', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const make = (d: ReturnType<typeof disk>): { saver: PageSaver; states: SaveState[] } => {
    const states: SaveState[] = []
    return { saver: new PageSaver(d.save, d.text, (s) => states.push(s)), states }
  }

  it('saves the first letter at once, and the rest without a write per letter', async () => {
    const d = disk()
    const { saver, states } = make(d)
    saver.change('a')
    await vi.advanceTimersByTimeAsync(20)
    expect(d.text).toBe('a')
    for (const t of ['ab', 'abc', 'abcd']) {
      saver.change(t)
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(d.writes.length).toBeLessThanOrEqual(3)
    expect(d.text).toBe('abcd')
    expect(saver.clean).toBe(true)
    expect(states.at(-1)).toBe('saved')
  })
  it('never waits longer than a moment while somebody types without a break', async () => {
    const d = disk()
    const { saver } = make(d)
    for (let i = 1; i <= 100; i++) {
      saver.change('x'.repeat(i))
      await vi.advanceTimersByTimeAsync(50)
      expect(i - d.text.length).toBeLessThanOrEqual(8)
    }
  })
  it('sends what is left when the window closes, also while a save is running', async () => {
    const d = disk()
    const { saver } = make(d)
    saver.change('a')
    saver.change('ab')
    saver.flush()
    await vi.advanceTimersByTimeAsync(20)
    expect(d.text).toBe('ab')
  })
  it('says that it failed, keeps trying, and recovers', async () => {
    const d = disk('old')
    d.broken = true
    const { saver, states } = make(d)
    saver.change('new')
    await vi.advanceTimersByTimeAsync(4000)
    expect(states.at(-1)).toBe('failed')
    d.broken = false
    saver.change('newer')
    await vi.advanceTimersByTimeAsync(4000)
    expect(d.text).toBe('newer')
    expect(states.at(-1)).toBe('saved')
  })
  it('does not write over another window, and does not bring back a deleted page', async () => {
    const d = disk('old')
    const { saver, states } = make(d)
    d.text = ''
    saver.change('old and more')
    await vi.advanceTimersByTimeAsync(20)
    expect(states.at(-1)).toBe('changed')
    saver.change('still typing')
    saver.flush()
    await vi.advanceTimersByTimeAsync(5000)
    expect(d.text).toBe('')
  })
})
