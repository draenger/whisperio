import { net } from 'electron'

/**
 * fetch through Chromium's network, which knows the system's proxy and certificates; Node's own fetch knows
 * neither. Requests carry API keys, so a redirect is an error and no cookies go along. Answers carry what the user
 * said, so Chromium must not put them into its cache on disk.
 */
export function netFetch(url: string, init: RequestInit): Promise<Response> {
  return net.fetch(url, { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store' })
}
