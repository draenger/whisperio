/**
 * Turns the technical text of a failure into something a person can act on. Used for new failures and
 * for what older versions stored in the history. Text that is already readable passes through.
 */
export function friendlyError(raw: string): string {
  // Electron wraps whatever a main-process handler threw.
  const text = raw.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '').trim()
  const api = text.match(/^(.+?) API error (\d{3})\b/)
  if (api) {
    const [, provider, code] = api
    const status = Number(code)
    if (status === 401 || status === 403) return `${provider} did not accept the API key. Check it in Settings, Providers.`
    if (status === 402 || text.includes('insufficient_quota')) return `Your ${provider} account has no credit left.`
    if (status === 413) return `The recording is too long for ${provider}.`
    if (status === 429) return `Too many requests to ${provider} at once. Wait a moment and try again.`
    if (status >= 500) return `${provider} has a problem right now. Try again later. (error ${status})`
    return `${provider} could not process this recording. (error ${status})`
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|net::ERR_|fetch failed|\bnetwork\b/.test(text)) {
    return 'Could not reach the provider. Check your connection, or the address of your own server.'
  }
  return text
}
