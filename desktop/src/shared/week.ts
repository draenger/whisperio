/** Days and weeks in local time. A day is "2027-01-02", a week is "week-" and its Monday. */

const two = (n: number): string => String(n).padStart(2, '0')
export const dayKey = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`

/** The Monday of the week, at midnight. `weeks` moves it: -1 is the week before. Not by hours: a day may have 23 or 25. */
export function mondayOf(d: Date, weeks = 0): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + 7 * weeks)
}

export const weekKey = (monday: Date): string => `week-${dayKey(monday)}`

/** The days of a day or a week, or null when it is neither. */
export function daysIn(scope: unknown): string[] | null {
  const m = typeof scope === 'string' ? /^(week-)?(\d{4})-(\d\d)-(\d\d)$/.exec(scope) : null
  if (!m) return null
  const [year, month, day] = [Number(m[2]), Number(m[3]) - 1, Number(m[4])]
  const first = new Date(year, month, day)
  if (dayKey(first) !== `${m[2]}-${m[3]}-${m[4]}`) return null // the 31st of February
  if (!m[1]) return [dayKey(first)]
  if (first.getDay() !== 1) return null
  return Array.from({ length: 7 }, (_, i) => dayKey(new Date(year, month, day + i)))
}

export const isWeek = (scope: string): boolean => scope.startsWith('week-')
