import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

/**
 * Deleting by age trusts the clock. A clock that is a year ahead makes every recording old, so after a jump nothing
 * is deleted for a week: time to notice it, or for the system to put it right.
 */
const DAY_MS = 86_400_000
/** Longer than most holidays. A computer that was off for longer only waits a week more. */
const JUMP_MS = 30 * DAY_MS
const WAIT_MS = 7 * DAY_MS

/** `seen` = the clock when it was last looked at, `waitUntil` = nothing is deleted before that. */
export interface ClockState { seen: number; waitUntil: number }

export function judgeClock(before: ClockState | null, now: number): { state: ClockState; fine: boolean } {
  // Nothing to compare with: the next look decides.
  if (!before) return { state: { seen: now, waitUntil: 0 }, fine: false }
  const jumped = now < before.seen - DAY_MS || now > before.seen + JUMP_MS
  const waitUntil = jumped ? now + WAIT_MS : before.waitUntil
  return { state: { seen: now, waitUntil }, fine: now >= waitUntil }
}

/** Notes the time, and says whether it can be trusted for deleting. Any doubt means no. */
export function clockLooksRight(now: number): boolean {
  const path = join(app.getPath('userData'), 'clock.json')
  let before: ClockState | null = null
  try {
    const { seen, waitUntil } = JSON.parse(readFileSync(path, 'utf-8')) as ClockState
    if (Number.isFinite(seen) && Number.isFinite(waitUntil)) before = { seen, waitUntil }
  } catch { /* the first start, or a damaged file */ }
  const { state, fine } = judgeClock(before, now)
  try {
    writeFileSync(path, JSON.stringify(state))
  } catch {
    return false // the next look would compare with an old time
  }
  return fine
}
