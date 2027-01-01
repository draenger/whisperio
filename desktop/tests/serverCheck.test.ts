import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ netFetch: vi.fn(), sameServerPost: vi.fn(), starts: false }))
vi.mock('../src/main/netFetch', () => ({ netFetch: h.netFetch }))
vi.mock('../src/main/stt/sameServerPost', () => ({ sameServerPost: h.sameServerPost }))
vi.mock('../src/main/localServer', () => ({ managedServerCanStart: () => h.starts }))
vi.mock('electron', () => ({ app: {}, net: {}, BrowserWindow: {} }))
import { checkOwnServer } from '../src/main/serverCheck'
import { fullAddress } from '../src/shared/serverOrigin'

/** Path -> status, or what it throws. */
const server = (paths: Record<string, number | Error>, type = 'application/json'): void => {
  h.netFetch.mockImplementation(async (url: string) => {
    const answer = paths[new URL(url).pathname] ?? 404
    if (answer instanceof Error) throw answer
    return new Response('{}', { status: answer, headers: { 'content-type': type } })
  })
}
const urls = (): string[] => h.netFetch.mock.calls.map(([url]) => url as string)

beforeEach(() => { h.netFetch.mockReset(); h.sameServerPost.mockReset(); h.starts = false })

describe('the address as it was meant', () => {
  it.each([
    ['localhost:8080', 'http://localhost:8080'], ['192.168.1.5:9000/v1', 'http://192.168.1.5:9000/v1'], ['nas:9000', 'http://nas:9000'],
    ['box.lan/v1/', 'http://box.lan/v1'], ['100.101.2.3:9000', 'http://100.101.2.3:9000'], ['100.200.2.3:9000', 'https://100.200.2.3:9000'], ['stt.example.com/v1', 'https://stt.example.com/v1'], [' http://nas/v1/ ', 'http://nas/v1'],
    ['http://nas:8080/inference', 'http://nas:8080'], ['https://a.example/v1/audio/transcriptions', 'https://a.example/v1'],
    ['http://nas.local:9000/other', 'http://nas.local:9000/other'], ['', ''], ['not an address', 'not an address']
  ])('%j -> %j', (typed, full) => expect(fullAddress(typed)).toBe(full))
})

describe('checking an own server', () => {
  it('sends no audio and asks only the address that was entered', async () => {
    server({ '/v1/audio/transcriptions': 400 })
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '')).toMatchObject({ ok: true })
    expect(urls()).toEqual(['http://nas:9000/v1/audio/transcriptions', 'http://nas:9000/v1/whisperio-check'])
    for (const [, { body, headers }] of h.netFetch.mock.calls) {
      expect(body).not.toContain('filename')
      expect(body.length).toBeLessThan(200)
      expect(headers).not.toHaveProperty('Authorization')
    }
  })

  it('an error of the server: a second of silence tells a broken one from one that only misses the file', async () => {
    const broken = (status: number, text: unknown): void => {
      h.netFetch.mockImplementation(async (_url: string, { body }: { body: unknown }) => body instanceof FormData ? Response.json({ text }, { status }) : new Response('{}', { status: 500 }))
    }
    broken(500, '')
    expect(await checkOwnServer('http://nas:9000/v1', '', '', 'small')).toMatchObject({ ok: false, message: expect.stringContaining('error 500') })
    const form = h.netFetch.mock.calls[1][1].body as FormData
    expect(form.get('model')).toBe('small')
    const wav = new Uint8Array(await (form.get('file') as Blob).arrayBuffer())
    expect(wav.length).toBe(32_044)
    expect(wav.subarray(44).every((b) => b === 0)).toBe(true)
    broken(200, '')
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '')).toMatchObject({ ok: true })
    broken(200, undefined)
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '')).toMatchObject({ ok: false })
  })

  it('whether it is still there takes one request, without any sound', async () => {
    server({ '/v1/audio/transcriptions': 500 })
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '', 'alive')).toMatchObject({ ok: true })
    expect(h.netFetch).toHaveBeenCalledTimes(1)
    h.netFetch.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'))
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '', 'alive')).toMatchObject({ ok: false })
  })

  it('a check that repeats by itself never sends sound, and says when only sound could tell', async () => {
    h.netFetch.mockImplementation(async () => Response.json({}, { status: 500 }))
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '', 'silent')).toMatchObject({ ok: false, unclear: true })
    h.netFetch.mockImplementation(async () => Response.json({}, { status: 400 }))
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '', 'silent')).toMatchObject({ ok: false, unclear: true })
    // Gone from this address, and the other one says the same about everything.
    h.netFetch.mockImplementation(async (url: string) => Response.json({}, { status: url.includes('/v1/') ? 404 : 400 }))
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '', 'alive')).toMatchObject({ ok: false, unclear: true })
    expect(h.netFetch.mock.calls.some(([, { body }]) => body instanceof FormData)).toBe(false)
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '')).toMatchObject({ ok: false, sentSound: true })
  })

  it('something that answers every path the same way is not a speech server', async () => {
    h.netFetch.mockImplementation(async () => Response.json({ hello: 'world' }))
    expect(await checkOwnServer('http://nas:9000', '', '', '')).toMatchObject({ ok: false })
  })

  it('a redirect is named, and a key that cannot be sent is not blamed on the server', async () => {
    h.netFetch.mockRejectedValue(new Error("Attempted to redirect, but redirect policy was 'error'"))
    h.sameServerPost.mockRejectedValue(new Error('Blocked redirect: redirect to a different server'))
    expect((await checkOwnServer('http://nas:9000', '', '', '')).message).toContain('another address')
    h.netFetch.mockClear()
    expect((await checkOwnServer('http://nas:9000', 'a\u2022b', 'http://nas:9000', '')).message).toContain('The key has a character')
    expect(h.netFetch).not.toHaveBeenCalled()
  })

  it('a server that only sends it to another path of its own is Ready, as a dictation would work', async () => {
    h.netFetch.mockRejectedValue(new Error("Attempted to redirect, but redirect policy was 'error'"))
    h.sameServerPost.mockImplementation(async (url: string) => new Response('{}', { status: url.endsWith('/inference') ? 400 : 404 }))
    expect(await checkOwnServer('http://nas:9000', 'secret', 'http://nas:9000', '')).toMatchObject({ ok: true })
    expect(h.sameServerPost.mock.calls[0][1].headers.Authorization).toBe('Bearer secret')
  })

  it('takes the key along only to the server it was entered for', async () => {
    server({ '/inference': 200 })
    await checkOwnServer('http://nas:9000', 'secret', 'http://nas:9000', '')
    await checkOwnServer('http://nas:9001', 'secret', 'http://nas:9000', '')
    expect(h.netFetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(['Bearer secret', 'Bearer secret', undefined, undefined])
  })

  it.each([
    ['', /Enter the address/], ['not an address', /not an address/], ['ftp://nas', /not an address/]
  ])('%j: asks nobody', async (address, message) => {
    expect(await checkOwnServer(address, 'k', '', '')).toMatchObject({ ok: false, message: expect.stringMatching(message) })
    expect(h.netFetch).not.toHaveBeenCalled()
  })

  it('a half address is completed first, and http:// on the internet is not asked at all', async () => {
    expect(await checkOwnServer('localhost:8080', '', '', '')).toMatchObject({ ok: false, suggestion: 'http://localhost:8080' })
    expect(await checkOwnServer('http://stt.example.com/v1', 'k', 'http://stt.example.com', '')).toMatchObject({ ok: false, suggestion: 'https://stt.example.com/v1' })
    expect(h.netFetch).not.toHaveBeenCalled()
  })

  it('a dead server says what to do', async () => {
    server({ '/inference': new TypeError('net::ERR_CONNECTION_REFUSED') })
    expect(await checkOwnServer('http://localhost:8080', '', '', '')).toEqual({ ok: false, message: 'No answer from localhost:8080. Start the server, and check the address and the port.' })
    server({ '/inference': Object.assign(new Error('late'), { name: 'TimeoutError' }) })
    expect(await checkOwnServer('http://localhost:8080', '', '', '')).toMatchObject({ ok: false, late: true, message: expect.stringContaining('did not answer in time') })
  })

  it('a wrong path: offers the right one on the same server, or explains both', async () => {
    server({ '/v1/audio/transcriptions': 422 })
    expect(await checkOwnServer('http://nas:9000', '', '', '')).toMatchObject({ ok: false, suggestion: 'http://nas:9000/v1' })
    server({ '/inference': 400 })
    expect(await checkOwnServer('http://nas:9000/v1', '', '', '')).toMatchObject({ ok: false, suggestion: 'http://nas:9000' })
    server({})
    const neither = await checkOwnServer('http://nas:9000', '', '', '')
    expect(neither).toMatchObject({ ok: false, message: expect.stringContaining('/v1') })
    expect(neither.suggestion).toBeUndefined()
    expect(new Set(urls().map((u) => new URL(u).origin))).toEqual(new Set(['http://nas:9000']))
  })

  it('a web page that answers everything is not a speech server', async () => {
    server({ '/inference': 200, '/v1/audio/transcriptions': 200 }, 'text/html; charset=utf-8')
    expect((await checkOwnServer('http://router.local', '', '', '')).ok).toBe(false)
  })

  it.each([[401, '', /needs a key/], [401, 'k', /does not accept this key/], [503, '', /model is loaded/]])('status %s with key %j', async (status, key, message) => {
    server({ '/inference': status })
    expect(await checkOwnServer('http://nas', key, 'http://nas', '')).toMatchObject({ ok: false, message: expect.stringMatching(message) })
  })

  it("the app's own server may be stopped: it starts by itself, so nobody is asked", async () => {
    h.starts = true
    expect((await checkOwnServer('http://127.0.0.1:8178', '', '', 'ggml-base')).ok).toBe(true)
    expect(h.netFetch).not.toHaveBeenCalled()
  })
})
