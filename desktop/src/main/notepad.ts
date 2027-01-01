import { MAX_PAGE } from '../shared/notepad'
import { daysIn, isWeek } from '../shared/week'
import { getPage, savePage } from './recordingStore'

/** The notepad, as the windows may use it: one page a day, and nothing else. */
const isDay = (day: unknown): day is string => daysIn(day) !== null && !isWeek(day as string)

export function readPage(day: unknown): string {
  if (!isDay(day)) throw new Error('Not a day')
  return getPage(day)
}

export async function writePage(day: unknown, text: unknown, base: unknown): Promise<'saved' | 'changed'> {
  if (!isDay(day) || typeof text !== 'string' || typeof base !== 'string' || text.length > MAX_PAGE) throw new Error('Not a page')
  return (await savePage(day, text, base)) ? 'saved' : 'changed'
}
