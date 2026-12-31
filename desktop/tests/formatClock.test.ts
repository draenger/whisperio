import { describe, it, expect } from 'vitest'
import { formatClock } from '../src/renderer/formatClock'

describe('formatClock', () => {
  it.each([[0, '0:00'], [7, '0:07'], [59.9, '0:59'], [60, '1:00'], [65, '1:05'], [754, '12:34'], [-1, '0:00']])(
    '%s s -> %s',
    (seconds, text) => expect(formatClock(seconds)).toBe(text)
  )
})
