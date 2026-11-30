import { describe, it, expect, vi } from 'vitest'
import { createPinnedWindowController, matchPinned, type PinnedWindow } from '../src/main/dictation/pinnedWindow'
import type { WindowCatalog, WindowInfo } from '../src/main/dictation/targetWindow'

const chat: WindowInfo = { id: 10, title: 'Chat', processName: 'chat.exe' }
const other: WindowInfo = { id: 20, title: 'Editor', processName: 'code.exe' }

function mk(open: WindowInfo[] = [chat, other], stored: PinnedWindow | null = null) {
  let pin = stored
  let foreground = other.id
  const native: WindowCatalog = {
    list: () => open,
    describe: (h) => open.find((w) => w.id === h) ?? null,
    getForeground: () => foreground,
    isWindow: (h) => open.some((w) => w.id === h),
    isOwnWindow: (h) => h === 99,
    focus: vi.fn((h: number) => {
      foreground = h
      return true
    })
  }
  const changed = vi.fn()
  const c = createPinnedWindowController(native, { get: () => pin, set: (p) => { pin = p } }, changed)
  return { c, native, changed, pin: () => pin, setForeground: (h: number) => { foreground = h } }
}

describe('matchPinned', () => {
  it('prefers the handle while it belongs to the same program', () => {
    expect(matchPinned(chat, [{ ...chat, title: 'renamed' }])?.title).toBe('renamed')
  })
  it('falls back to a single exact title after a restart', () => {
    expect(matchPinned({ ...chat, id: 1 }, [chat, other])).toEqual(chat)
  })
  it('never guesses between windows of the same program', () => {
    const another = { id: 11, title: 'Another chat', processName: 'chat.exe' }
    expect(matchPinned({ ...chat, id: 1 }, [another])).toBeNull()
    expect(matchPinned({ ...chat, id: 1 }, [chat, { ...chat, id: 12 }])).toBeNull()
  })
  it('ignores a recycled handle owned by another program', () => {
    expect(matchPinned(chat, [{ ...chat, processName: 'evil.exe' }])).toBeNull()
  })
})

describe('pinned window controller', () => {
  it('does nothing without a pin or without a native backend', () => {
    expect(mk().c.deliver()).toBe('none')
    const unsupported = createPinnedWindowController(null, { get: () => chat, set: () => {} })
    expect([unsupported.supported, unsupported.deliver(), unsupported.status()]).toEqual([false, 'none', null])
    expect(unsupported.list()).toEqual([])
  })
  it('focuses the pinned window from anywhere', () => {
    const { c, native } = mk([chat, other], chat)
    expect(c.deliver()).toBe('ready')
    expect(native.focus).toHaveBeenCalledWith(chat.id)
    expect(c.isForeground()).toBe(true)
  })
  it('reports a closed window and a refused focus', () => {
    expect(mk([other], chat).c.deliver()).toBe('missing')
    const { c, native } = mk([chat, other], chat)
    vi.mocked(native.focus).mockReturnValue(false)
    expect(c.deliver()).toBe('failed')
  })
  it('stores the new handle when the window is found again by title', () => {
    const m = mk([chat], { ...chat, id: 1 })
    expect(m.c.status()).toMatchObject({ id: chat.id, available: true })
    expect(m.pin()?.id).toBe(chat.id)
    expect(m.changed).toHaveBeenCalled()
  })
  it('keeps showing an unavailable pin', () => {
    expect(mk([other], chat).c.status()).toMatchObject({ title: 'Chat', available: false })
  })
  it('refuses own and unknown windows', () => {
    const m = mk([chat, { id: 99, title: 'Whisperio', processName: 'Whisperio.exe' }])
    expect(m.c.pin(99)).toBeNull()
    expect(m.c.pin(12345)).toBeNull()
    expect(m.pin()).toBeNull()
  })
  it('hotkey pins the focused window and unpins it on the second press', () => {
    const m = mk()
    m.setForeground(chat.id)
    expect(m.c.toggleForeground()).toBe('pinned')
    expect(m.c.toggleForeground()).toBe('unpinned')
    expect(m.pin()).toBeNull()
  })
})
