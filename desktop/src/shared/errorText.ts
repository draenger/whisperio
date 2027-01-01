/** What stt/openai.ts calls the user's own server in its errors. */
const OWN_SERVER = 'Self-hosted'

/**
 * Turns the technical text of a failure into something a person can act on. Used for new failures and
 * for what older versions stored in the history. Text that is already readable passes through.
 */
export function friendlyError(raw: string): string {
  // Electron wraps whatever a main-process handler threw.
  const text = raw.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '').trim()
  // Several providers failed one after the other: explain each of them.
  const parts = text.split(/(?:;\s*|\n+|\s\|\s)(?=\S.*? API error \d{3}\b)/)
  if (parts.length > 1) return parts.map(friendlyError).join(' ')
  // A mistake in the app itself: its words help a programmer, not the user.
  if (/^Cannot (read|set) propert|\bis not (a function|defined|iterable|a constructor)\b/.test(text)) return 'Something went wrong inside Whisperio. Try again.'
  const api = text.match(/^(.+?) API error (\d{3})\b/)
  if (api) {
    const own = api[1] === OWN_SERVER
    const provider = own ? 'Your server' : api[1]
    const status = Number(api[2])
    if (own && status === 401) return 'Your server did not accept the key, or it needs one. Check it in Settings, Providers.'
    if (own && status === 404) return 'Your server has no speech to text at this address. Most servers need /v1 at the end; whisper-server needs the address without it. Check it in Settings, Providers.'
    if (own && status >= 500) return `Your server reported an error. Check that it runs and that its model is loaded. (error ${status})`
    if (status === 402 || text.includes('insufficient_quota')) return `Your ${provider} account has no credit left.`
    if (status === 401) return `${provider} did not accept the API key. Check it in Settings, Providers.`
    if (status === 403) return `${provider} refused access. Check what your API key and account are allowed to do.`
    if (status === 413) return `The recording is too long for ${provider}.`
    if (status === 429) return `Too many requests to ${provider} at once. Wait a moment and try again.`
    if (status >= 500) return `${provider} has a problem right now. Try again later. (error ${status})`
    return `${provider} could not process this recording. (error ${status})`
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|net::ERR_|fetch failed|\bnetwork\b/.test(text)) {
    return 'Could not reach the provider. Check your connection, or the address of your own server.'
  }
  if (text.includes('Blocked redirect')) return 'The server sent the request on to another address. Whisperio did not follow, so your key and your voice stayed with the server you chose. Check its address in Settings, Providers.'
  const late = text.match(/^(.+?) transcription request timed out/)
  if (late) return `${late[1] === OWN_SERVER ? 'Your server' : late[1]} did not answer in time. Try again.`
  if (/^Failed to parse .*response|response contained no text/.test(text)) return 'The provider sent an answer that Whisperio cannot read. Try again later.'
  if (text.startsWith('The local model needs WAV audio')) return 'This recording could not be prepared for the local model. Try Transcribe again, or use a cloud provider.'
  return text
}

/** True when the way out of a failure is in Settings, Providers. */
export function needsProviderSettings(raw: string): boolean {
  return /API key configured|API error 40[123]\b|insufficient_quota|server URL|Self-hosted API error 404|Blocked redirect/.test(raw)
}
