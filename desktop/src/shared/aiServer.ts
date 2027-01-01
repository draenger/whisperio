import { isOnDeviceBaseUrl } from './onDevice'
import { serverOrigin } from './serverOrigin'

const OPENAI = 'https://api.openai.com'

interface AiSettings {
  aiProvider?: string
  aiBaseUrl?: string
  openaiApiKey?: string
  aiServerKey?: string
  aiServerKeyServer?: string
}

const isOpenAI = (s: AiSettings): boolean => !s.aiProvider || s.aiProvider === 'openai'

/** The server at "Server address" when it is not OpenAI itself and the chosen AI provider uses it, else empty. */
export function ownAiServer(s: AiSettings): string {
  if (!isOpenAI(s) && s.aiProvider !== 'local') return ''
  const origin = serverOrigin(s.aiBaseUrl)
  return origin === OPENAI ? '' : origin
}

/**
 * That server, as long as nobody has said which key it gets. Older versions sent it the OpenAI key without asking,
 * so until the user decides nothing is sent there. Empty when there is nothing to decide.
 */
export function undecidedAiServer(s: AiSettings): string {
  const server = ownAiServer(s)
  return isOpenAI(s) && s.openaiApiKey?.trim() && s.aiServerKeyServer !== server ? server : ''
}

/** The key entered for that server, if any. */
export function aiServerKeyFor(s: AiSettings): string {
  const server = ownAiServer(s)
  return server && s.aiServerKeyServer === server ? s.aiServerKey?.trim() ?? '' : ''
}

/** "nas.local:9000", for a sentence. */
export const hostOf = (origin: string): string => origin.replace(/^https?:\/\//, '')

/** Who gets the text, by a name the user knows. `onDevice` = it does not leave this computer. */
export function aiRecipient(settings: AiSettings): { name: string; onDevice: boolean } {
  if (settings.aiProvider === 'anthropic') return { name: 'Anthropic', onDevice: false }
  if (settings.aiProvider === 'replicate') return { name: 'Replicate', onDevice: false }
  const server = ownAiServer(settings)
  if (server) return { name: hostOf(server), onDevice: isOnDeviceBaseUrl(server) }
  if (settings.aiProvider !== 'local') return { name: 'OpenAI', onDevice: false }
  // No address: the app's own server on this computer. One that cannot be read is never used.
  return serverOrigin(settings.aiBaseUrl)
    ? { name: hostOf(serverOrigin(settings.aiBaseUrl)), onDevice: false }
    : { name: 'this computer', onDevice: true }
}
