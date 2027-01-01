import { aiRecipient } from './aiServer'

/** What decides who can get the audio. Everything is optional: the settings may come from an older version. */
interface WhoGetsAudio {
  providerChain?: readonly string[]
  sttProvider?: string
  fallbackEnabled?: boolean
  openaiBaseUrl?: string
  openaiApiKey?: string
  elevenlabsApiKey?: string
  groqApiKey?: string
  deepgramApiKey?: string
  assemblyaiApiKey?: string
  mistralApiKey?: string
  replicateApiKey?: string
  unreadableKeys?: readonly string[]
  settingsUnknown?: unknown
  cleanupAuto?: boolean
  cleanupMode?: string
  aiProvider?: string
  aiBaseUrl?: string
}

function isThisComputer(address: string | undefined): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address ?? '').hostname)
  } catch {
    return false
  }
}

/**
 * True only when every provider that could get the audio, also after another one failed, runs on this computer.
 * The same for its text, which automatic cleanup sends on. A cloud provider without a key gets nothing. When in doubt: false.
 */
export function audioStaysHere(settings: WhoGetsAudio): boolean {
  if (settings.settingsUnknown) return false
  if (settings.cleanupAuto && settings.cleanupMode !== 'off' && !aiRecipient(settings).onDevice) return false
  let chain = settings.providerChain ?? []
  if (chain.length === 0) {
    const first = settings.sttProvider || 'openai'
    chain = settings.fallbackEnabled ? [first, first === 'openai' ? 'elevenlabs' : 'openai'] : [first]
  }
  const isLocal = (id: string): boolean => id === 'parakeet' || (id === 'selfhosted' && isThisComputer(settings.openaiBaseUrl))
  const getsNothing = (id: string): boolean => {
    const key = `${id}ApiKey`
    return id !== 'selfhosted' && !settings[key as keyof WhoGetsAudio] && !settings.unreadableKeys?.includes(key)
  }
  return chain.some(isLocal) && chain.every((id) => isLocal(id) || getsNothing(id))
}
