import { net } from 'electron'
import { friendlyError } from '../shared/errorText'

/**
 * "Where do I get a key?" and "does this key work?" for the speech providers. The addresses live here,
 * so the settings window can only name a provider, never choose where a key is sent.
 */
interface KeyInfo {
  name: string
  /** The provider's page where keys are made. */
  page: string
  /** A free request that only answers when the key is right. */
  check: string
  headers: (key: string) => Record<string, string>
}

const bearer = (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` })

const PROVIDERS: Record<string, KeyInfo> = {
  openai: { name: 'OpenAI', page: 'https://platform.openai.com/api-keys', check: 'https://api.openai.com/v1/models', headers: bearer },
  groq: { name: 'Groq', page: 'https://console.groq.com/keys', check: 'https://api.groq.com/openai/v1/models', headers: bearer },
  mistral: { name: 'Mistral', page: 'https://console.mistral.ai/api-keys', check: 'https://api.mistral.ai/v1/models', headers: bearer },
  replicate: { name: 'Replicate', page: 'https://replicate.com/account/api-tokens', check: 'https://api.replicate.com/v1/account', headers: bearer },
  elevenlabs: {
    name: 'ElevenLabs',
    page: 'https://elevenlabs.io/app/settings/api-keys',
    check: 'https://api.elevenlabs.io/v1/user',
    headers: (key) => ({ 'xi-api-key': key })
  },
  deepgram: {
    name: 'Deepgram',
    page: 'https://console.deepgram.com/',
    check: 'https://api.deepgram.com/v1/projects',
    headers: (key) => ({ Authorization: `Token ${key}` })
  },
  assemblyai: {
    name: 'AssemblyAI',
    page: 'https://www.assemblyai.com/dashboard/api-keys',
    check: 'https://api.assemblyai.com/v2/transcript?limit=1',
    headers: (key) => ({ Authorization: key })
  }
}

const TIMEOUT_MS = 15_000

/** Null for anything that is not one of our providers. */
export function keyPageUrl(provider: unknown): string | null {
  return typeof provider === 'string' && Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider].page : null
}

export interface KeyCheck {
  /** False only when the provider refused the key; null when it did not say. */
  ok: boolean | null
  message: string
}

/** Sends the key to its own provider, once, because the user pressed "Check". Never throws. */
export async function checkProviderKey(provider: unknown, key: unknown): Promise<KeyCheck> {
  if (typeof provider !== 'string' || !Object.hasOwn(PROVIDERS, provider)) return { ok: false, message: 'Unknown provider.' }
  const trimmed = typeof key === 'string' ? key.trim() : ''
  if (!trimmed) return { ok: false, message: 'Paste a key first.' }
  const { name, check, headers } = PROVIDERS[provider]
  try {
    // Chromium's network, like the dictation itself: it knows the system's proxy and certificates.
    const response = await net.fetch(check, {
      method: 'GET', headers: headers(trimmed), redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (response.ok) return { ok: true, message: `${name} accepts this key.` }
    // A restricted ElevenLabs key may not read the account, but it was recognised.
    if (provider === 'elevenlabs' && (await response.text().catch(() => '')).includes('missing_permissions')) {
      return { ok: true, message: `${name} accepts this key. It is restricted, so make sure speech to text is allowed.` }
    }
    // Not a wrong key: it may be limited to some requests, or the account to some regions.
    if (response.status === 403) return { ok: null, message: `${name} refused this check, which does not have to mean that the key is wrong. Try a dictation.` }
    if (response.status === 401) return { ok: false, message: `${name} does not accept this key.` }
    return { ok: null, message: friendlyError(`${name} API error ${response.status}`) }
  } catch {
    // No details: a header with an illegal character would be quoted in the error, key included.
    return { ok: null, message: `Could not ask ${name}. Check your connection and that the key was pasted whole.` }
  }
}
