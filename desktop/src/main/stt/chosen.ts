import type { AppSettings, ProviderId } from '../settingsManager'
import { hostOf } from '../../shared/aiServer'
import { runsOnDevice } from '../../shared/onDevice'
import { parakeetAllowed } from './parakeet'
import { isParakeetModelReady } from './parakeetModel'

/**
 * Who may get the user's audio. The app promises that it goes only to providers the user turned on, so every
 * way out of the app asks here: a stored key alone is not a choice.
 */

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  selfhosted: 'Local Model',
  replicate: 'Replicate',
  groq: 'Groq',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
  mistral: 'Mistral',
  parakeet: 'On-device (Parakeet)'
}

/** The providers the user turned on, in their order. Empty when only a switched-off on-device model is left. */
export function chosenProviders(settings: AppSettings): ProviderId[] {
  let chain: ProviderId[]
  if (settings.providerChain && settings.providerChain.length > 0) {
    chain = settings.providerChain
  } else {
    // Settings without a list: one provider, and a backup if the user asked for one.
    chain = [settings.sttProvider || 'openai']
    if (settings.fallbackEnabled) chain.push(settings.sttProvider === 'openai' ? 'elevenlabs' : 'openai')
  }
  // EXPERIMENTAL: with the flag off a leftover 'parakeet' must never run, and nothing takes its place.
  return parakeetAllowed(settings) ? chain : chain.filter((p) => p !== 'parakeet')
}

/** These can tell speakers apart. */
const CAN_TELL_SPEAKERS: readonly ProviderId[] = ['elevenlabs', 'openai', 'deepgram', 'assemblyai']

function ableToTellSpeakers(settings: AppSettings): ProviderId[] {
  return chosenProviders(settings).filter((p) => CAN_TELL_SPEAKERS.includes(p))
}

/** For conversations: the first of the chosen providers that can tell speakers apart and has a key. */
export function chosenForConversation(settings: AppSettings): ProviderId | null {
  return ableToTellSpeakers(settings).find((p) => isProviderConfigured(settings, p)) ?? null
}

/** Why there is none. Nothing is sent in that case. */
export function noConversationProviderMessage(settings: AppSettings): string {
  const keyless = ableToTellSpeakers(settings)[0]
  if (keyless) return `No ${PROVIDER_LABELS[keyless]} API key configured. Open Settings to set it.`
  return (
    'None of the providers you turned on can tell speakers apart, so nothing was sent. ' +
    'Turn on ElevenLabs, OpenAI, Deepgram or AssemblyAI in Settings, Providers.'
  )
}

/**
 * The engines that could transcribe a recording now, for a menu the user picks one from. Turned-on ones first, in
 * the user's order. One that is turned off may be listed: picking it by name is a choice, a stored key alone is not.
 */
export function enginesToPickFrom(settings: AppSettings, conversation: boolean): { id: ProviderId; label: string; on: boolean; goesTo: string | null }[] {
  const on = chosenProviders(settings)
  const all = [...on, ...(Object.keys(PROVIDER_LABELS) as ProviderId[]).filter((p) => !on.includes(p))]
  return all
    .filter((p) => (!conversation || CAN_TELL_SPEAKERS.includes(p)) && isProviderConfigured(settings, p))
    .map((id) => ({
      id, label: PROVIDER_LABELS[id], on: on.includes(id),
      // Null = the audio stays on this computer. An own server is named by its address.
      goesTo: runsOnDevice(id, settings) ? null : id === 'selfhosted' ? hostOf(settings.openaiBaseUrl) : PROVIDER_LABELS[id]
    }))
}

/** What a window sent as the picked engine. Throws for anything that is not one. */
export function pickedEngine(value: unknown): ProviderId | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && Object.hasOwn(PROVIDER_LABELS, value)) return value as ProviderId
  throw new Error('Unknown provider.')
}

export function isProviderConfigured(settings: AppSettings, provider: ProviderId): boolean {
  // 'openai' means api.openai.com, full stop: the openai branch of
  // transcribeWithProvider() hardcodes DEFAULT_OPENAI_BASE and never reads
  // settings.openaiBaseUrl -- that setting belongs to the 'selfhosted'
  // provider below. Counting a bare base URL as "configured" here kept a
  // keyless openai in the fallback chain, so the chain burned its first hop
  // on a provider guaranteed to throw 'No OpenAI API key configured' instead
  // of going straight to the next configured provider. The api key is the
  // only thing this branch actually needs.
  if (provider === 'openai') return !!settings.openaiApiKey
  if (provider === 'elevenlabs') return !!settings.elevenlabsApiKey
  if (provider === 'selfhosted') return !!settings.openaiBaseUrl?.trim()
  if (provider === 'replicate') return !!settings.replicateApiKey
  if (provider === 'groq') return !!settings.groqApiKey
  if (provider === 'deepgram') return !!settings.deepgramApiKey
  if (provider === 'assemblyai') return !!settings.assemblyaiApiKey
  if (provider === 'mistral') return !!settings.mistralApiKey
  // EXPERIMENTAL: hidden/unconfigured unless the flag is on AND the model files exist.
  if (provider === 'parakeet') return parakeetAllowed(settings) && isParakeetModelReady()
  return false
}
