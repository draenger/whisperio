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
