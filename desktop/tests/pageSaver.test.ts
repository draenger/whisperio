import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dropPages, keepPage, openPage, PageSaver, type SaveState } from '../src/renderer/components/recordings/pageSaver'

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
    for (let i = 1; i <= 20; i++) { // a second of typing, slower than the disk
      saver.change('abcd' + 'x'.repeat(i))
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(d.writes.length).toBeLessThanOrEqual(7)
    saver.change('abcd')
    await vi.advanceTimersByTimeAsync(400)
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
  it('a page that could not be saved is still there later, and is saved when that works again', async () => {
    const d = disk('old')
    d.broken = true
    const { saver } = make(d)
    keepPage('2020-01-02', saver)
    saver.change('new')
    await vi.advanceTimersByTimeAsync(4000)
    const again: SaveState[] = []
    expect(openPage('2020-01-02')!.text).toBe('new')
    expect(openPage('2020-01-02')!.listen((s) => again.push(s))).toBe('failed')
    d.broken = false
    await vi.advanceTimersByTimeAsync(4000)
    expect(d.text).toBe('new')
    expect(again.at(-1)).toBe('saved')
    dropPages()
  })
  it('a save that ends after the page was deleted starts no other one', async () => {
    const d = disk()
    const { saver, states } = make(d)
    keepPage('2020-01-02', saver)
    saver.change('a')
    dropPages('2020-01-02')
    saver.change('ab')
    await vi.advanceTimersByTimeAsync(5000)
    expect(d.writes).toEqual(['a']) // it was on its way; the deletion comes after it
    expect(states.at(-1)).toBe('changed')
  })
  it('a page that was never saved does not come back after it was deleted', async () => {
    const d = disk()
    d.broken = true
    const { saver } = make(d)
    const other = make(disk()).saver
    keepPage('2020-01-02', saver)
    keepPage('2020-01-03', other)
    saver.change('typed on a full disk')
    await vi.advanceTimersByTimeAsync(3500) // and it goes on trying
    dropPages('2020-01-02')
    d.broken = false
    saver.flush()
    await vi.advanceTimersByTimeAsync(9000)
    expect(d.text).toBe('')
    expect(openPage('2020-01-02')).toBeUndefined()
    expect(openPage('2020-01-03')).toBe(other)
    dropPages()
    expect(openPage('2020-01-03')).toBeUndefined()
  })
})
