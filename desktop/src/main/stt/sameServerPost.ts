import { net } from 'electron'
import { GUARDED_REDIRECT, guardRedirects } from '../llm/redirectGuard'

/**
 * A POST that goes the way a dictation goes (openai.ts): it follows a redirect inside the same server, and refuses every
 * other one with "Blocked redirect".
 */
export async function sameServerPost(url: string, init: { headers: Record<string, string>; body: string | FormData; signal: AbortSignal }): Promise<Response> {
  const packed = new Response(init.body) // turns a form into bytes, with its boundary
  const body = Buffer.from(await packed.arrayBuffer())
  const headers = { 'Content-Type': packed.headers.get('content-type') ?? 'application/octet-stream', ...init.headers }
  return new Promise((resolve, reject) => {
    const request = net.request({ method: 'POST', url, redirect: GUARDED_REDIRECT })
    for (const [name, value] of Object.entries(headers)) request.setHeader(name, value)
    const stop = (): void => { reject(init.signal.reason as Error); request.abort() }
    if (init.signal.aborted) return stop()
    init.signal.addEventListener('abort', stop, { once: true })
    guardRedirects(request, url, reject)
    request.on('error', reject)
    request.on('response', (response) => {
      const parts: Buffer[] = []
      response.on('data', (part: Buffer) => { parts.push(part) })
      response.on('error', reject)
      response.on('end', () => {
        init.signal.removeEventListener('abort', stop)
        const type = response.headers['content-type']
        resolve(new Response([204, 205, 304].includes(response.statusCode) ? null : Buffer.concat(parts).toString('utf-8'), {
          status: response.statusCode, headers: { 'content-type': Array.isArray(type) ? type[0] : type ?? '' }
        }))
      })
    })
    request.write(body)
    request.end()
  })
}
