import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'whisperio-clock-'))
const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }))
import { clockLooksRight } from '../src/main/clockGuard'

const DAY = 86_400_000
const NOW = new Date(2027, 0, 10).getTime()
const file = join(dir, 'clock.json')
beforeEach(() => { h.dir = dir; rmSync(file, { force: true }) })
afterAll(() => rmSync(dir, { recursive: true }))

describe('may the clock be trusted for deleting old recordings', () => {
  it('yes, from the second look on, also after a holiday', () => {
    expect(clockLooksRight(NOW)).toBe(false)
    expect(clockLooksRight(NOW + 1000)).toBe(true)
    expect(clockLooksRight(NOW + 21 * DAY)).toBe(true)
  })

  it.each([['a year ahead', 365], ['a year back', -365], ['two days back', -2]])('not for a week after it jumped %s', (_, days) => {
    clockLooksRight(NOW)
    const then = NOW + days * DAY
    expect(clockLooksRight(then)).toBe(false)
    expect(clockLooksRight(then + 6 * DAY)).toBe(false)
    expect(clockLooksRight(then + 7 * DAY)).toBe(true)
  })

  it('not when it jumps again and again', () => {
    clockLooksRight(NOW)
    for (const days of [365, 0, 365, 1, 366]) expect(clockLooksRight(NOW + days * DAY)).toBe(false)
  })

  it('not with a damaged note, or when it cannot be written', () => {
    for (const bad of ['', '{', 'null', '{"seen":"x","waitUntil":0}', '{"seen":1}']) {
      writeFileSync(file, bad)
      expect(clockLooksRight(NOW)).toBe(false)
      expect(JSON.parse(readFileSync(file, 'utf-8')).seen).toBe(NOW)
    }
    h.dir = join(dir, 'missing')
    expect(clockLooksRight(NOW + 1000)).toBe(false)
  })
})
