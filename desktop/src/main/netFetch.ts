import { net } from 'electron'

/**
 * fetch through Chromium's network, which knows the system's proxy and certificates; Node's own fetch knows
 * neither. Requests carry API keys, so a redirect is an error and no cookies go along. Answers carry what the
 * user said: Chromium would keep a copy of some of them in the profile, where deleting a recording cannot reach.
 */
export function netFetch(url: string, init: RequestInit): Promise<Response> {
  return net.fetch(url, { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store' })
}
