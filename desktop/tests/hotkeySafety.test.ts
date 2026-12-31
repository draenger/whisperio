import { describe, it, expect } from 'vitest'
import { hotkeyProblem } from '../src/shared/hotkey'

describe('hotkeyProblem', () => {
  it.each(['Ctrl+Shift+Space', 'Alt+D', 'Meta+Shift+K', 'F9', 'Shift+F9', 'Insert', 'Pause', 'Ctrl+Plus', 'Ctrl+Shift+C'])('accepts %s', (c) => expect(hotkeyProblem(c)).toBeNull())
  it.each(['A', 'Shift+A', 'Space', 'Enter'])('%s would block typing', (c) => expect(hotkeyProblem(c)).toContain('stop working'))
  it.each(['Ctrl', 'Ctrl+Shift', 'Ctrl+A+B', ''])('"%s" is not a hotkey', (c) => expect(hotkeyProblem(c)).toContain('one key'))
  it.each(['Ctrl+C', 'Ctrl+V', 'Meta+X', 'Ctrl+Z'])('%s stays with the other programs', (c) => expect(hotkeyProblem(c)).toContain('copy or paste'))
  it('names the hotkey that already uses the keys', () => {
    expect(hotkeyProblem('Ctrl+Alt+D', { 'Command Mode Hotkey': 'ctrl+alt+d' })).toContain('already the Command Mode Hotkey')
    expect(hotkeyProblem('Ctrl+Alt+D', { 'Command Mode Hotkey': '' })).toBeNull()
  })
})
