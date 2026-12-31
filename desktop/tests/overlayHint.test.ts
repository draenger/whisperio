import { describe, it, expect } from 'vitest'
import { isHoldSupported, isHoldEffective } from '../src/main/dictation/overlayHint'

describe('overlayHint', () => {
  it('supports hold on win32/darwin only', () => {
    expect(isHoldSupported('win32')).toBe(true)
    expect(isHoldSupported('darwin')).toBe(true)
    expect(isHoldSupported('linux')).toBe(false)
  })
  it('hold is effective only for hold mode on supported platforms', () => {
    expect(isHoldEffective('hold', 'win32')).toBe(true)
    expect(isHoldEffective('hold', 'linux')).toBe(false)
    expect(isHoldEffective('toggle', 'darwin')).toBe(false)
  })
})
