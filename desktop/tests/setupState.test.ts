import { describe, it, expect } from 'vitest'
import { isSetUp } from '../src/renderer/components/settings/setupState'

describe('isSetUp', () => {
  it('a fresh install is not set up', () => expect(isSetUp({ providerChain: ['openai'], credentials: { openai: '' } })).toBe(false))
  it('spaces are not a key', () => expect(isSetUp({ providerChain: ['openai'], credentials: { openai: '  ' } })).toBe(false))
  it('a key of a provider outside the chain does not count', () =>
    expect(isSetUp({ providerChain: ['openai'], credentials: { groq: 'gsk' } })).toBe(false))
  it('any usable provider in the chain is enough', () =>
    expect(isSetUp({ providerChain: ['openai', 'selfhosted'], credentials: { selfhosted: 'http://127.0.0.1:8178' } })).toBe(true))
})
