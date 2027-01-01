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
