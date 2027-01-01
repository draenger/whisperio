import { describe, it, expect, vi, beforeEach } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { fetch: netFetch } }))
import { checkProviderKey, keyPageUrl } from '../src/main/providerKeys'

const answer = (status: number, body = ''): void => { netFetch.mockResolvedValue(new Response(body, { status })) }

describe('provider keys', () => {
  beforeEach(() => { netFetch.mockReset() })

  it('sends the trimmed key only to its own provider', async () => {
    answer(200)
    expect((await checkProviderKey('groq', ' abc ')).ok).toBe(true)
    expect(netFetch).toHaveBeenCalledTimes(1)
    const [url, init] = netFetch.mock.calls[0]
    expect(new URL(url).hostname).toBe('api.groq.com')
    expect(init.headers).toEqual({ Authorization: 'Bearer abc' })
    // A key never follows a redirect.
    expect(init.redirect).toBe('error')
  })

  it.each([['selfhosted', 'k'], ['__proto__', 'k'], ['constructor', 'k'], [null, 'k'], ['openai', ''], ['openai', 5]])('asks nobody for %s / "%s"', async (provider, key) => {
    expect((await checkProviderKey(provider, key)).ok).toBe(false)
    expect(netFetch).not.toHaveBeenCalled()
  })

  it('tells a wrong key from a provider with a problem', async () => {
    answer(401)
    expect(await checkProviderKey('openai', 'k')).toEqual({ ok: false, message: 'OpenAI does not accept this key.' })
    // Only the provider's "no" may turn the answer red.
    for (const status of [429, 500, 503]) {
      answer(status)
      const down = await checkProviderKey('openai', 'k')
      expect(down.ok).toBeNull()
      expect(down.message).not.toContain('does not accept')
    }
    netFetch.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'))
    expect((await checkProviderKey('openai', 'k')).ok).toBeNull()
  })

  it('accepts a restricted ElevenLabs key', async () => {
    answer(401, '{"detail":{"status":"missing_permissions"}}')
    expect((await checkProviderKey('elevenlabs', 'k')).ok).toBe(true)
    answer(401, '{"detail":{"status":"invalid_api_key"}}')
    expect((await checkProviderKey('elevenlabs', 'k')).ok).toBe(false)
  })

  it('does not call a key wrong when the provider only refuses this question (403)', async () => {
    answer(403)
    const refused = await checkProviderKey('openai', 'k')
    expect(refused.ok).toBeNull()
    expect(refused.message).not.toContain('does not accept')
  })

  it('never repeats the key in an error', async () => {
    netFetch.mockRejectedValue(new TypeError('invalid header value: Bearer secret-key'))
    expect((await checkProviderKey('openai', 'secret-key')).message).not.toContain('secret-key')
  })

  it('opens only the pages it knows', () => {
    expect(keyPageUrl('openai')).toMatch(/^https:\/\/platform\.openai\.com\//)
    for (const bad of ['https://example.com', '__proto__', undefined]) expect(keyPageUrl(bad)).toBeNull()
  })
})
