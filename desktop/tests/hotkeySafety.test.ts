import { describe, it, expect } from 'vitest'
import { isSafeHotkey } from '../src/shared/hotkey'

describe('isSafeHotkey', () => {
  it.each(['Ctrl+Shift+Space', 'Alt+D', 'Meta+Shift+K', 'F9', 'Shift+F9', 'Insert', 'Pause', 'Ctrl+Plus'])('accepts %s', (c) => expect(isSafeHotkey(c)).toBe(true))
  it.each(['A', 'Shift+A', 'Space', 'Enter', 'Ctrl', 'Ctrl+Shift', 'Ctrl+A+B', ''])('refuses "%s"', (c) => expect(isSafeHotkey(c)).toBe(false))
})
