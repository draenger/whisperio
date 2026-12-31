const THIS_COMPUTER = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i
const PRIVATE_NETWORK = /^(10(\.\d{1,3}){3}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|192\.168(\.\d{1,3}){2})$|\.local$/i

/** Never throws: a half-typed address is just "no host". */
function hostOf(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return ''
  // People type a bare host:port for Ollama and friends.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    return new URL(withScheme).hostname
  } catch {
    return ''
  }
}

/** True only for an address on this computer: the one case where "on-device" is a fact. */
export function isOnDeviceBaseUrl(rawUrl: string | undefined): boolean {
  return THIS_COMPUTER.test(hostOf(rawUrl))
}

/** This computer or the local network: somebody's own server, not a cloud provider. */
export function isPrivateBaseUrl(rawUrl: string | undefined): boolean {
  return isOnDeviceBaseUrl(rawUrl) || PRIVATE_NETWORK.test(hostOf(rawUrl))
}

interface ProviderSettings { openaiBaseUrl?: string; aiBaseUrl?: string }

/** Whether audio or text handed to this provider stays on this computer. */
export function runsOnDevice(provider: string, settings: ProviderSettings): boolean {
  if (provider === 'parakeet') return true
  if (provider === 'selfhosted') return isOnDeviceBaseUrl(settings.openaiBaseUrl)
  if (provider === 'local') return isOnDeviceBaseUrl(settings.aiBaseUrl)
  return false
}
