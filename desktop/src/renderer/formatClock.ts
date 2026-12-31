/** Seconds as a clock: 7 -> "0:07", 65 -> "1:05". */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Seconds in words: 6.25 -> "6.3s", 95 -> "1m 35s". Rounded once, so there is never a "60s". */
export function formatDuration(seconds: number): string {
  if (Number(seconds.toFixed(1)) < 60) return `${seconds.toFixed(1)}s`
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}m ${total % 60}s`
}
