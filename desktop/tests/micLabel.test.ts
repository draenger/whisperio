import { describe, it, expect } from 'vitest'
import { cleanMicLabel, resolveMicLabel } from '../src/renderer/audio/micLabel'

const devices = [
  { deviceId: 'default', groupId: 'g1', kind: 'audioinput', label: 'Default - Mikrofon (Genesis Radium 350D)' },
  { deviceId: 'abc', groupId: 'g1', kind: 'audioinput', label: 'Mikrofon (Genesis Radium 350D) (331a:5027)' },
  { deviceId: 'out', groupId: 'g1', kind: 'audiooutput', label: 'Speakers' }
]

describe('microphone label', () => {
  it('strips alias prefixes and USB ids', () => {
    expect(cleanMicLabel('Default - Zestaw (OpenRun Pro 2)')).toBe('Zestaw (OpenRun Pro 2)')
    expect(cleanMicLabel('Domyślny - Mikrofon (Realtek(R) Audio)')).toBe('Mikrofon (Realtek(R) Audio)')
    expect(cleanMicLabel('Mikrofon (USB) (331a:5027)')).toBe('Mikrofon (USB)')
  })
  it('names the physical device behind the default alias', () => {
    const track = { label: 'Default', getSettings: () => ({ deviceId: 'default', groupId: 'g1' }) }
    expect(resolveMicLabel(track, devices)).toBe('Mikrofon (Genesis Radium 350D)')
  })
  it('uses the track label for a specific device and survives missing data', () => {
    expect(resolveMicLabel({ label: 'Blue Yeti', getSettings: () => ({ deviceId: 'x' }) }, devices)).toBe('Blue Yeti')
    expect(resolveMicLabel({ label: '' })).toBe('')
  })
})
