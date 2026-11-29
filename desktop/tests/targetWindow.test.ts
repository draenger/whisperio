import { describe, it, expect, vi } from 'vitest'
import { createTargetWindowController, createFocusKeeper, type NativeWindows } from '../src/main/dictation/targetWindow'

function mk(over: Partial<NativeWindows> = {}, enabled = true) {
  const native: NativeWindows = {
    getForeground: vi.fn(() => 100),
    isWindow: vi.fn(() => true),
    isOwnWindow: vi.fn(() => false),
    focus: vi.fn(() => true),
    ...over
  }
  const onMissing = vi.fn()
  return { native, onMissing, c: createTargetWindowController(native, { isEnabled: () => enabled, onMissing }) }
}

describe('target window lock', () => {
  it('restores focus to the captured window when focus moved', () => {
    let fg = 100
    const { c, native } = mk({ getForeground: vi.fn(() => fg) })
    c.capture()
    fg = 200
    expect(c.restore()).toBe('restored')
    expect(native.focus).toHaveBeenCalledWith(100)
  })
  it('does nothing when already focused', () => {
    const { c, native } = mk()
    c.capture()
    expect(c.restore()).toBe('already')
    expect(native.focus).not.toHaveBeenCalled()
  })
  it('falls back + hints when the window was closed', () => {
    let fg = 100
    const { c, native, onMissing } = mk({ getForeground: vi.fn(() => fg), isWindow: vi.fn(() => false) })
    c.capture()
    fg = 200
    expect(c.restore()).toBe('missing')
    expect(onMissing).toHaveBeenCalledWith('missing')
    expect(native.focus).not.toHaveBeenCalled()
  })
  it('reports failed focus', () => {
    let fg = 100
    const { c, onMissing } = mk({ getForeground: vi.fn(() => fg), focus: vi.fn(() => false) })
    c.capture()
    fg = 200
    expect(c.restore()).toBe('failed')
    expect(onMissing).toHaveBeenCalledWith('failed')
  })
  it('never locks own windows; disabled and no-native are no-ops', () => {
    expect(mk({ isOwnWindow: vi.fn(() => true) }).c.restore()).toBe('none')
    const d = mk({}, false)
    d.c.capture()
    expect(d.c.restore()).toBe('disabled')
    expect(createTargetWindowController(null, { isEnabled: () => true }).restore()).toBe('disabled')
  })
})

describe('focus keeper', () => {
  function keeper() {
    let fg = 100
    const native: NativeWindows = {
      getForeground: () => fg,
      isWindow: () => true,
      isOwnWindow: (h) => h >= 900,
      focus: vi.fn(() => true)
    }
    return { k: createFocusKeeper(native), native, set: (h: number) => { fg = h } }
  }
  it('returns focus to the last foreign window after an own window took it', () => {
    const { k, native, set } = keeper()
    k.remember()
    set(901)
    k.remember()
    k.giveBack()
    expect(native.focus).toHaveBeenCalledWith(100)
  })
  it('leaves focus alone when the user is in another app', () => {
    const { k, native, set } = keeper()
    k.remember()
    set(200)
    k.giveBack()
    expect(native.focus).not.toHaveBeenCalled()
  })
  it('is a no-op without a native backend', () => {
    const k = createFocusKeeper(null)
    k.remember()
    expect(() => k.giveBack()).not.toThrow()
  })
})
