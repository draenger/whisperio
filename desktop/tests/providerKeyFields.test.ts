import { describe, it, expect } from 'vitest'
import { keysOf, withoutUnchangedKeys } from '../src/shared/providerKeyFields'

describe('withoutUnchangedKeys', () => {
  const known = keysOf({ openaiApiKey: '', groqApiKey: 'gsk', whisperModel: 'm', mistralApiKey: undefined })

  it('leaves out keys that nobody changed, and keeps every other setting', () => {
    expect(withoutUnchangedKeys({ openaiApiKey: '', groqApiKey: 'gsk', mistralApiKey: '', whisperModel: '' }, known)).toEqual({ whisperModel: '' })
  })

  it('sends a key that was typed, and one that was removed', () => {
    expect(withoutUnchangedKeys({ openaiApiKey: 'sk', groqApiKey: '' }, known)).toEqual({ openaiApiKey: 'sk', groqApiKey: '' })
  })
})
