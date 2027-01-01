import { describe, expect, it } from 'vitest'
import { daysIn, dayKey, mondayOf, weekKey } from '../src/shared/week'
import { weekStats } from '../src/renderer/components/recordings/weekStats'
import type { RecordingEntry } from '../src/renderer/components/recordings/recording'

describe('weeks', () => {
  it('start on Monday, also over the end of a year', () => {
    for (const day of [28, 29, 30, 31]) expect(weekKey(mondayOf(new Date(2026, 11, day, 23, 59)))).toBe('week-2026-12-28')
    expect(weekKey(mondayOf(new Date(2027, 0, 3)))).toBe('week-2026-12-28') // a Sunday
    expect(dayKey(mondayOf(new Date(2027, 0, 4), -1))).toBe('2026-12-28')
  })
  it('have seven different days, also when the clock changes', () => {
    // The last Sunday of March and of October (Europe), the second of March and the first of November (America).
    for (const monday of ['2026-03-23', '2026-10-19', '2026-03-02', '2026-10-26']) expect(new Set(daysIn(`week-${monday}`)).size).toBe(7)
    expect(daysIn('week-2026-12-28')).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])
  })
  it.each([['Africa/Cairo', '2026-10-26'], ['Europe/Warsaw', '2026-10-19'], ['America/New_York', '2026-10-26']])('have no day twice where a day has 25 hours (%s)', (zone, monday) => {
    const before = process.env.TZ
    process.env.TZ = zone // in Cairo the long day is a Thursday, in the middle of the week
    try {
      const first = new Date(`${monday}T00:00`)
      expect([0, 8].map((d) => new Date(first.getFullYear(), 9, first.getDate() + d).getTimezoneOffset()).reduce((a, b) => b - a)).toBe(60)
      expect(new Set(daysIn(`week-${monday}`)).size).toBe(7)
      expect(dayKey(mondayOf(mondayOf(first, 1), -1))).toBe(monday)
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
  it('a day is itself, and anything else is nothing', () => {
    expect(daysIn('2027-01-02')).toEqual(['2027-01-02'])
    for (const bad of ['week-2026-12-29', '2027-02-31', 'week-', '', '__proto__', '../x', null, 5, {}]) expect(daysIn(bad)).toBeNull()
  })
})

describe('weekStats', () => {
  const rec = (day: number, over: Partial<RecordingEntry> = {}): RecordingEntry => ({
    id: String(Math.random()), filename: '', filepath: '', timestamp: new Date(2027, 0, day, 12).getTime(), duration: 60,
    status: 'completed', provider: 'openai', size: 0, transcription: Array(76).fill('word').join(' \n'), ...over
  })
  const days = daysIn('week-2027-01-04')!

  it('counts only text of that week', () => {
    const all = [rec(3), rec(4), rec(10), rec(11), rec(5, { status: 'failed' }), rec(6, { transcription: ' ' })]
    expect(weekStats(all, days)).toMatchObject({ recordings: 2, words: 152, minutes: 2, saved: 2 }) // 4 minutes of typing
  })
  it('does not promise time when speaking was slower than typing', () => {
    expect(weekStats([rec(4, { duration: 3600 })], days).saved).toBe(0)
    expect(weekStats([], days)).toMatchObject({ recordings: 0, words: 0, saved: 0 })
  })
  it('a streak survives the morning, and ends after a day without text', () => {
    const now = new Date(2027, 0, 7, 8)
    expect(weekStats([rec(6), rec(5), rec(4)], days, now).streak).toBe(3)
    expect(weekStats([rec(7), rec(6)], days, now).streak).toBe(2)
    expect(weekStats([rec(5), rec(4)], days, now).streak).toBe(0)
  })
})
