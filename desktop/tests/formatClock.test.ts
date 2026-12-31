import { describe, it, expect } from 'vitest'
import { formatClock, formatDuration } from '../src/renderer/formatClock'

describe('formatClock', () => {
  it.each([[0, '0:00'], [7, '0:07'], [59.9, '0:59'], [60, '1:00'], [65, '1:05'], [754, '12:34'], [-1, '0:00']])(
    '%s s -> %s',
    (seconds, text) => expect(formatClock(seconds)).toBe(text)
  )
})

describe('formatDuration', () => {
  it.each([[0, '0.0s'], [6.25, '6.3s'], [59.94, '59.9s'], [59.97, '1m 0s'], [60, '1m 0s'], [119.6, '2m 0s'], [95, '1m 35s'], [3600, '60m 0s']])('%s s', (s, text) => expect(formatDuration(s)).toBe(text))
})
