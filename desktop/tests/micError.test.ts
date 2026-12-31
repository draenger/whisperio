import { describe, it, expect } from 'vitest'
import { micErrorMessage } from '../src/renderer/audio/micError'

const named = (name: string): Error => Object.assign(new Error('Requested device not found'), { name })

describe('micErrorMessage', () => {
  it.each([
    ['NotFoundError', /No microphone found/],
    ['NotAllowedError', /privacy settings/],
    ['NotReadableError', /Another app/]
  ])('%s tells the user what to do', (name, text) => expect(micErrorMessage(named(name))).toMatch(text))

  it('keeps the original text of anything else', () => {
    expect(micErrorMessage(new Error('odd'))).toBe('odd')
    expect(micErrorMessage('plain')).toBe('plain')
  })
})
