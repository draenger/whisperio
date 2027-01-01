import { describe, it, expect } from 'vitest'
import { hotkeyProblem } from '../src/shared/hotkey'

describe('hotkeyProblem', () => {
  it.each(['Ctrl+Shift+Space', 'Alt+D', 'Meta+Shift+K', 'F9', 'Shift+F9', 'Insert', 'Pause', 'Ctrl+Plus', 'Ctrl+Shift+C', 'MediaPlayPause', 'MediaNextTrack'])('accepts %s', (c) => expect(hotkeyProblem(c)).toBeNull())
  it.each(['A', 'Shift+A', 'Space', 'Enter'])('%s would block typing', (c) => expect(hotkeyProblem(c)).toContain('stop working'))
  it.each(['Ctrl', 'Ctrl+Shift', 'Ctrl+A+B', ''])('"%s" is not a hotkey', (c) => expect(hotkeyProblem(c)).toContain('one key'))
  it.each(['Ctrl+C', 'Ctrl+V', 'Meta+X', 'Ctrl+Z', 'Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Enter', 'Alt+Tab', 'Alt+F4'])('%s stays with the other programs', (c) => expect(hotkeyProblem(c)).toContain('nearly every program'))
  it.each(['Ctrl+Alt+A', 'Ctrl+Alt+S', 'Ctrl+Alt+Shift+Z', 'Ctrl+Alt+E', 'Ctrl+Alt+2'])('%s is how AltGr types a letter such as ą', (c) => expect(hotkeyProblem(c)).toContain('special'))
  it('leaves the app its own spare hotkeys', () => {
    for (const c of ['Ctrl+Shift+Space', 'Alt+Shift+Space', 'Ctrl+Alt+D']) expect(hotkeyProblem(c)).toBeNull()
  })
  it('names the hotkey that already uses the keys', () => {
    expect(hotkeyProblem('Ctrl+Alt+D', { 'Command Mode Hotkey': 'ctrl+alt+d' })).toContain('already the Command Mode Hotkey')
    expect(hotkeyProblem('Ctrl+Alt+D', { 'Command Mode Hotkey': '' })).toBeNull()
  })
})
