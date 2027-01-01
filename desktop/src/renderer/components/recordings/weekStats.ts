import { dayKey } from '../../../shared/week'
import type { RecordingEntry } from './recording'

/** How fast people type, to say what speaking saved. An average, so the result is called "about". */
export const TYPING_WPM = 38

export interface WeekStats { recordings: number; words: number; minutes: number; saved: number; streak: number }

const hasText = (r: RecordingEntry): boolean => r.status === 'completed' && !!r.transcription?.trim()
const wordsIn = (text: string): number => text.trim().split(/\s+/).length

/** Numbers about the days of one week, counted on this computer. */
export function weekStats(all: readonly RecordingEntry[], days: readonly string[], now = new Date()): WeekStats {
  const made = all.filter((r) => hasText(r) && days.includes(dayKey(new Date(r.timestamp))))
  const words = made.reduce((sum, r) => sum + wordsIn(r.transcription!), 0)
  const minutes = made.reduce((sum, r) => sum + r.duration, 0) / 60
  return { recordings: made.length, words, minutes, saved: Math.max(0, Math.round(words / TYPING_WPM - minutes)), streak: streakOf(all, now) }
}

/** Days in a row with a text, up to today. A day that has only begun does not break it. */
function streakOf(all: readonly RecordingEntry[], now: Date): number {
  const days = new Set(all.filter(hasText).map((r) => dayKey(new Date(r.timestamp))))
  const before = (n: number): string => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n))
  let back = days.has(before(0)) ? 0 : 1
  let streak = 0
  while (days.has(before(back))) { streak++; back++ }
  return streak
}
