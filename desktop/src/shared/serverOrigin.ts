import { isPrivateBaseUrl } from './onDevice'

/** Names that only exist in a home or office network, and the addresses of Tailscale. */
const OWN_NETWORK = /^[^.:]+$|\.(lan|home\.arpa|internal)$|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/i

/**
 * What a person most likely meant: with http:// or https:// in front, without a slash or the path of the request at the
 * end. The host and the port are never changed. Something that cannot be an address comes back as it was typed.
 */
export function fullAddress(typed: string | undefined | null): string {
  const text = (typed ?? '').trim()
  if (!text || /\s/.test(text)) return text
  const bare = text.replace(/\/+$/, '').replace(/\/(audio\/transcriptions|inference)$/i, '')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(bare)) return bare
  try {
    const { hostname } = new URL(`http://${bare}`)
    return `${isPrivateBaseUrl(bare) || OWN_NETWORK.test(hostname) ? 'http' : 'https'}://${bare}`
  } catch {
    return text
  }
}

/**
 * The server an address leads to: scheme, host and port. The key of an own server may only be sent there, so
 * another port counts as another server. Empty for something that is not an http(s) address yet.
 */
export function serverOrigin(address: string | undefined | null): string {
  try {
    const url = new URL((address ?? '').trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : ''
  } catch {
    return ''
  }
}
