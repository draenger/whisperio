import { describe, it, expect } from 'vitest'
import { createHotkeyCapture } from '../src/renderer/components/settings/hotkeyCapture'
import { isMediaKeyAccelerator, effectiveHotkeyMode, MEDIA_PLAY_PAUSE } from '../src/main/dictation/overlayHint'

describe('hotkey capture', () => {
  it('commits Ctrl+Shift+D even when Shift is released before the letter (key case changes)', () => {
    const c = createHotkeyCapture()
    c.down({ key: 'Control', code: 'ControlLeft' })
    c.down({ key: 'Shift', code: 'ShiftLeft' })
    expect(c.down({ key: 'D', code: 'KeyD' })).toBe('Ctrl+Shift+D')
    c.up({ key: 'Shift', code: 'ShiftLeft' })
    expect(c.up({ key: 'd', code: 'KeyD' })).toBe('Ctrl+Shift+D')
  })

  it('commits on the first keyup', () => {
    const c = createHotkeyCapture()
    c.down({ key: 'Alt', code: 'AltLeft' })
    c.down({ key: ' ', code: 'Space' })
    expect(c.up({ key: 'Alt', code: 'AltLeft' })).toBe('Alt+Space')
  })
})

describe('media key hotkey', () => {
  it('recognises media accelerators and forces toggle mode', () => {
    expect(isMediaKeyAccelerator(MEDIA_PLAY_PAUSE)).toBe(true)
    expect(isMediaKeyAccelerator('Ctrl+Shift+Space')).toBe(false)
    expect(isMediaKeyAccelerator(null)).toBe(false)
    expect(effectiveHotkeyMode('hold', 'MediaPlayPause')).toBe('toggle')
    expect(effectiveHotkeyMode('hold', 'Ctrl+D')).toBe('hold')
  })
})
