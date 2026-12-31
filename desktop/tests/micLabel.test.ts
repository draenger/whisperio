import { describe, it, expect } from 'vitest'
import { micLabel } from '../src/renderer/audio/micLabel'

const track = (label: string, deviceId = 'abc'): MediaStreamTrack => ({ label, getSettings: () => ({ deviceId }) }) as never

describe('micLabel', () => {
  it.each([
    ['Microphone (Yeti Nano)', 'abc', 'Microphone (Yeti Nano)'],
    ['Default - Microphone (Yeti Nano)', 'default', 'Microphone (Yeti Nano)'],
    ['Domyślne — Mikrofon (Yeti)', 'default', 'Mikrofon (Yeti)'],
    ['Communications - Headset (046d:0a8f)', 'communications', 'Headset'],
    ['Studio - Left', 'abc', 'Studio - Left'],
    ['Default', 'default', 'Default microphone'],
    ['', 'abc', '']
  ])('%s (%s) is shown as "%s"', (label, id, shown) => {
    expect(micLabel(track(label, id))).toBe(shown)
  })
  it('survives a track without settings', () => {
    expect(micLabel({ label: 'USB mic' } as never)).toBe('USB mic')
    expect(micLabel(undefined)).toBe('')
  })
})
