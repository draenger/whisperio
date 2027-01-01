import type { AppSettings } from './settingsManager'

/**
 * What is known about the provider keys since the app started, so that "Ready" in the settings is the truth.
 * In memory only, and the keys never leave the main process from here. The settings file remembers which
 * providers have not accepted their key yet (uncheckedKeys), so a restart does not make a wrong key "Ready".
 */
export type KeyState = 'known' | 'accepted' | 'refused' | 'new'

const FIELDS: Record<string, keyof AppSettings> = {
  openai: 'openaiApiKey',
  elevenlabs: 'elevenlabsApiKey',
  replicate: 'replicateApiKey',
  groq: 'groqApiKey',
  deepgram: 'deepgramApiKey',
  assemblyai: 'assemblyaiApiKey',
  mistral: 'mistralApiKey'
}

/** The keys from before that were in use already, so nobody is asked to check them again. */
let known: Record<string, string> | null = null
const answers = new Map<string, { key: string; state: 'accepted' | 'refused' }>()
let onChange: () => void = () => {}

export function setKeyStateListener(listener: () => void): void {
  onChange = listener
}

const keyOf = (settings: AppSettings, provider: string): string => String(settings[FIELDS[provider]] ?? '').trim()

/** The first look at the settings after the start counts, later ones do nothing. */
export function rememberKnownKeys(settings: AppSettings): void {
  known ??= Object.fromEntries(Object.keys(FIELDS).filter((id) => !settings.uncheckedKeys?.includes(id)).map((id) => [id, keyOf(settings, id)]))
}

/** The providers whose key was pasted and never accepted. */
export function uncheckedKeys(settings: AppSettings): string[] {
  return Object.keys(FIELDS).filter((id) => {
    const key = keyOf(settings, id)
    const answer = answers.get(id)
    return !!key && known?.[id] !== key && !(answer?.key === key && answer.state === 'accepted')
  })
}

/** The provider has answered a request with this key. */
export function noteKeyAnswer(provider: string, key: unknown, state: 'accepted' | 'refused'): void {
  if (!Object.hasOwn(FIELDS, provider) || typeof key !== 'string' || !key.trim()) return
  const before = answers.get(provider)
  if (before?.key === key.trim() && before.state === state) return
  answers.set(provider, { key: key.trim(), state })
  onChange()
}

/** The same for a transcription: a success, or the error it ended with. */
export function noteTranscriptionAnswer(settings: AppSettings, provider: string, err?: Error): void {
  if (!Object.hasOwn(FIELDS, provider)) return
  // An empty account may answer 401 too; its text then goes on after the number.
  if (!err) noteKeyAnswer(provider, settings[FIELDS[provider]], 'accepted')
  else if (/ error 401$/.test(err.message)) noteKeyAnswer(provider, settings[FIELDS[provider]], 'refused')
}

/** `keys` are the ones in the settings window right now, by provider. */
export function keyStates(keys: unknown): Record<string, KeyState> {
  const states: Record<string, KeyState> = {}
  if (!keys || typeof keys !== 'object') return states
  for (const id of Object.keys(FIELDS)) {
    const value = (keys as Record<string, unknown>)[id]
    const key = typeof value === 'string' ? value.trim() : ''
    if (!key) continue
    const answer = answers.get(id)
    states[id] = answer?.key === key ? answer.state : known?.[id] === key ? 'known' : 'new'
  }
  return states
}
