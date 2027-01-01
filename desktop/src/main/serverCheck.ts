import { fullAddress, serverOrigin } from '../shared/serverOrigin'
import { isLocalHost } from './llm/provider'
import { managedServerCanStart } from './localServer'
import { netFetch } from './netFetch'

export interface ServerCheck {
  /** True only when something that turns speech into text has answered at this address. */
  ok: boolean
  message: string
  /** An address that would work, or that is probably meant. */
  suggestion?: string
}

const TIMEOUT_MS = 8000
const BOUNDARY = 'whisperio-check'
/** A request for a transcription without any audio. A speech server says that the file is missing; others do not know the path. */
const WITHOUT_AUDIO = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${BOUNDARY}--\r\n`

const isV1 = (address: string): boolean => address.includes('/v1')
/** The same rule as in transcribe.ts. */
const endpointOf = (address: string): string => `${address}${isV1(address) ? '/audio/transcriptions' : '/inference'}`

async function ask(address: string, key: string): Promise<'ok' | 'elsewhere' | number> {
  const response = await netFetch(endpointOf(address), {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: WITHOUT_AUDIO,
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  const page = (response.headers.get('content-type') ?? '').includes('text/html')
  void response.body?.cancel().catch(() => {})
  if ([401, 403, 502, 503, 504].includes(response.status)) return response.status
  return page || response.status === 404 || response.status === 405 ? 'elsewhere' : 'ok'
}

/**
 * Whether dictation would work with the user's own server. Nothing that was recorded is sent. Only the server at
 * `address` is asked, and it gets the key only when the key was entered for it. Never throws.
 */
export async function checkOwnServer(address: unknown, key: unknown, keyServer: unknown, model: unknown): Promise<ServerCheck> {
  const typed = typeof address === 'string' ? address.trim() : ''
  if (!typed) return { ok: false, message: 'Enter the address of the server first.' }
  const full = fullAddress(typed)
  const origin = serverOrigin(full)
  if (!origin) return { ok: false, message: 'This is not an address of a server. It looks like http://localhost:8080.' }
  if (full !== typed) return { ok: false, message: `The full address is ${full}.`, suggestion: full }
  const { protocol, hostname, host } = new URL(full)
  if (protocol === 'http:' && !isLocalHost(hostname)) {
    return { ok: false, message: 'A server on the internet needs https://, so that nobody on the way can listen.', suggestion: full.replace(/^http:/i, 'https:') }
  }
  if (managedServerCanStart(full, typeof model === 'string' ? model : '')) return { ok: true, message: 'Whisperio starts this model when you dictate.' }
  const token = typeof key === 'string' && origin === keyServer ? key.trim() : ''
  try {
    const answer = await ask(full, token)
    if (answer === 'ok') return { ok: true, message: `${host} answers and can turn speech into text.` }
    if (answer === 401 || answer === 403) return { ok: false, message: token ? 'Your server does not accept this key.' : 'Your server needs a key. Enter it below.' }
    if (answer !== 'elsewhere') return { ok: false, message: `Your server is there, but not ready. Check that its model is loaded. (error ${answer})` }
    const other = isV1(full) ? full.replace(/\/v1(\/.*)?$/, '') : `${full}/v1`
    if ((await ask(other, token).catch(() => 'elsewhere')) === 'ok') return { ok: false, message: 'The address is almost right.', suggestion: other }
    return {
      ok: false,
      message: 'A server answers, but there is no speech to text at this address. Most servers need /v1 at the end; whisper-server of whisper.cpp needs the address without it.'
    }
  } catch (err) {
    // No details: a header with an illegal character would be quoted in the error, key included.
    return (err as Error | null)?.name === 'TimeoutError'
      ? { ok: false, message: `${host} did not answer in time. It may be busy or still loading its model. Try again in a moment.` }
      : { ok: false, message: `No answer from ${host}. Start the server, and check the address and the port.` }
  }
}
