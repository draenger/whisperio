import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, it, vi } from 'vitest'

vi.unmock('../src/main/netFetch')
const fetch = vi.hoisted(() => vi.fn(async () => new Response('ok')))
vi.mock('electron', () => ({ net: { fetch } }))
import { netFetch } from '../src/main/netFetch'

it('goes through the network of the system, without cookies, leaves nothing on disk, and never follows a redirect', async () => {
  const signal = new AbortController().signal
  await netFetch('https://api.example.com/v1', { method: 'POST', headers: { a: 'b' }, signal, redirect: 'follow', credentials: 'include' })
  expect(fetch.mock.calls).toEqual([['https://api.example.com/v1', { method: 'POST', headers: { a: 'b' }, signal, redirect: 'error', credentials: 'omit', cache: 'no-store' }]])
})

it('is the only fetch of the main process: another one would not work behind a proxy', () => {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
  const others = walk(join(__dirname, '../src/main')).filter((f) =>
    /(^|[^.\w])fetch\(/m.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')))
  expect(others).toEqual([])
})
