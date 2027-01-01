import { fullAddress, serverOrigin } from '../shared/serverOrigin'
import { isLocalHost } from './llm/provider'
import { managedServerCanStart } from './localServer'
import { netFetch } from './netFetch'
import { modelFor } from '../shared/serverModel'
import { sameServerPost } from './stt/sameServerPost'

export interface ServerCheck {
  /** True only when something that turns speech into text has answered at this address. */
  ok: boolean
  message: string
  /** An address that would work, or that is probably meant. */
  suggestion?: string
  /** It took the request and has not answered yet: busy, or stuck. Nobody can tell which. */
  late?: boolean
  /** Without sound nobody can tell, and it was not allowed to send any. */
  unclear?: boolean
  /** It has got sound and did not make text of it. Asking the same way again would say the same. */
  sentSound?: boolean
}

/**
 * For a check that repeats by itself. Both send no sound: the server may cost money or be slow.
 * `alive`: it was fine a moment ago, so one request is enough to see that it is still there. `silent`: it was not.
 */
export type QuickCheck = 'alive' | 'silent'

const TIMEOUT_MS = 8000
const BOUNDARY = 'whisperio-check'
/** A request for a transcription without any audio. A speech server says that the file is missing; others do not know the path. */
const WITHOUT_AUDIO = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${BOUNDARY}--\r\n`

/** One second without any sound, as a WAV file. */
function silence(): Buffer {
  const wav = Buffer.alloc(44 + 32_000)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 32_000, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(32_000, 40)
  return wav
}

const isV1 = (address: string): boolean => address.includes('/v1')
/** The same rule as in transcribe.ts. */
const endpointOf = (address: string): string => `${address}${isV1(address) ? '/audio/transcriptions' : '/inference'}`

interface Asked { key: string; model: string; quick?: QuickCheck; sentSound?: boolean }

const isRedirect = (err: unknown): boolean => /redirect/i.test((err as Error | null)?.message ?? '')
async function post(url: string, { key }: Asked, body: string | FormData, type?: string): Promise<Response> {
  const headers: Record<string, string> = { ...(type ? { 'Content-Type': type } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) }
  try {
    return await netFetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    if (!isRedirect(err)) throw err
    // Inside the same server a dictation follows it, so the check has to do the same.
    return sameServerPost(url, { headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
  }
}
const askEmpty = async (url: string, asked: Asked): Promise<Response> => {
  const response = await post(url, asked, WITHOUT_AUDIO, `multipart/form-data; boundary=${BOUNDARY}`)
  void response.body?.cancel().catch(() => {})
  return response
}

type Answer = 'ok' | 'elsewhere' | 'unclear' | number

/** The certain way, for a server whose answer to an empty request says nothing. */
async function askWithSilence(url: string, asked: Asked): Promise<Answer> {
  if (asked.quick) return 'unclear'
  asked.sentSound = true
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(silence())], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', asked.model)
  form.append('response_format', 'json')
  const response = await post(url, asked, form)
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    return response.status >= 500 ? response.status : 'elsewhere'
  }
  const said = await response.json().catch((err: Error) => { if (err?.name === 'TimeoutError') throw err; return null }) as { text?: unknown } | null
  return typeof said?.text === 'string' ? 'ok' : 'elsewhere'
}

async function ask(address: string, asked: Asked, onlyAlive = false): Promise<Answer> {
  const url = endpointOf(address)
  const response = await askEmpty(url, asked)
  const { status } = response
  if ([401, 403, 502, 503, 504].includes(status)) return status
  if ((response.headers.get('content-type') ?? '').includes('text/html') || status === 404 || status === 405) return 'elsewhere'
  if (onlyAlive) return 'ok'
  // Broken, or one that calls the missing file an error of its own (LocalAI).
  if (status >= 500) return askWithSilence(url, asked)
  // Something that says the same about every path has not said that it knows this one.
  const nowhere = await askEmpty(`${address}/whisperio-check`, asked)
  return nowhere.status === status ? askWithSilence(url, asked) : 'ok'
}

/**
 * Whether dictation would work with the user's own server. Nothing that was recorded is sent, at most a second of silence. Only the server at
 * `address` is asked, and it gets the key only when the key was entered for it. Never throws.
 */
export async function checkOwnServer(address: unknown, key: unknown, keyServer: unknown, model: unknown, quick?: QuickCheck): Promise<ServerCheck> {
  const typed = typeof address === 'string' ? address.trim() : ''
  if (!typed) return { ok: false, message: 'Enter the address of the server first.' }
  const full = fullAddress(typed)
  const origin = serverOrigin(full)
  if (!origin) return { ok: false, message: 'This is not an address of a server. It looks like http://localhost:8080.' }
  // A slash or the path of the request at the end does no harm: dictation leaves it out too.
  if (!serverOrigin(typed)) return { ok: false, message: `The full address is ${full}.`, suggestion: full }
  const { protocol, hostname, host } = new URL(full)
  if (protocol === 'http:' && !isLocalHost(hostname)) {
    return { ok: false, message: 'A server on the internet needs https://, so that nobody on the way can listen.', suggestion: full.replace(/^http:/i, 'https:') }
  }
  if (managedServerCanStart(full, typeof model === 'string' ? model : '')) return { ok: true, message: 'Whisperio starts this model when you dictate.' }
  const token = typeof key === 'string' && origin === keyServer ? key.trim() : ''
  if (/[^\x20-\x7e]/.test(token)) return { ok: false, message: 'The key has a character that no key has. Copy it again.' }
  const asked: Asked = { key: token, model: modelFor(full, typeof model === 'string' ? model : ''), quick }
  const said = await askServer(full, host, asked)
  return asked.sentSound && !said.ok ? { ...said, sentSound: true } : said
}

async function askServer(full: string, host: string, asked: Asked): Promise<ServerCheck> {
  const unclear = { ok: false, unclear: true, message: `${host} answers, but whether it can turn speech into text is not known.` }
  try {
    const answer = await ask(full, asked, asked.quick === 'alive')
    if (answer === 'ok') return { ok: true, message: `${host} answers and can turn speech into text.` }
    if (answer === 401 || answer === 403) return { ok: false, message: asked.key ? 'Your server does not accept this key.' : 'Your server needs a key. Enter it below.' }
    if (answer === 'unclear') return unclear
    if (answer !== 'elsewhere') return { ok: false, message: `Your server is there, but not ready. Check that its model is loaded. (error ${answer})` }
    const other = isV1(full) ? full.replace(/\/v1(\/.*)?$/, '') : `${full}/v1`
    const there = await ask(other, asked).catch(() => 'elsewhere')
    if (there === 'unclear') return unclear
    if (there === 'ok') return { ok: false, message: 'The address is almost right.', suggestion: other }
    return {
      ok: false,
      message: 'A server answers, but there is no speech to text at this address. Most servers need /v1 at the end; whisper-server of whisper.cpp needs the address without it.'
    }
  } catch (err) {
    // No details: a header with an illegal character would be quoted in the error, key included.
    if (isRedirect(err)) {
      return { ok: false, message: `${host} sends the request on to another address. Whisperio does not follow, so that your key and your voice go only where you say. Enter the address it leads to.` }
    }
    return (err as Error | null)?.name === 'TimeoutError'
      ? { ok: false, late: true, message: `${host} did not answer in time. It may be busy or still loading its model. Try again in a moment.` }
      : { ok: false, message: `No answer from ${host}. Start the server, and check the address and the port.` }
  }
}
