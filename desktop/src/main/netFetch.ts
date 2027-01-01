import { net } from 'electron'

/**
 * fetch through Chromium's network, which knows the system's proxy and certificates; Node's own fetch knows
 * neither. Requests carry API keys, so a redirect is an error and no cookies go along.
 */
export function netFetch(url: string, init: RequestInit): Promise<Response> {
  return net.fetch(url, { ...init, redirect: 'error', credentials: 'omit' })
}
