/** The provider is busy or has a passing problem. It answered, so nothing was transcribed or billed yet. */
const PASSING = new Set([429, 500, 502, 503, 504])
const DEFAULT_WAIT_MS = 1_000
/** Nobody waits longer than this for a dictation; then the error is shown at once. */
const MAX_WAIT_MS = 10_000

interface Retryable extends Error {
  retryInMs?: number
}

/** Marks an HTTP failure after which sending the same audio once more makes sense. */
export function markRetryable(err: Error, status: number, retryAfter: string | string[] | null | undefined): Error {
  // An empty account also answers 429, and waiting does not fill it.
  if (!PASSING.has(status) || err.message.includes('insufficient_quota')) return err
  const wait = waitFor(Array.isArray(retryAfter) ? retryAfter[0] : retryAfter)
  if (wait <= MAX_WAIT_MS) (err as Retryable).retryInMs = wait
  return err
}

/** Retry-After is a number of seconds or a date. */
function waitFor(header: string | null | undefined): number {
  const value = header?.trim()
  if (!value) return DEFAULT_WAIT_MS
  const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? DEFAULT_WAIT_MS : Math.max(ms, 0)
}

/** Runs `send`, and once more when the provider asked to wait. Never after a timeout or a lost connection: the first try may have worked. */
export async function withOneRetry<T>(send: () => Promise<T>, onWait?: () => void): Promise<T> {
  try {
    return await send()
  } catch (err) {
    const wait = (err as Retryable | null)?.retryInMs
    if (wait === undefined) throw err
    onWait?.()
    await new Promise((resolve) => setTimeout(resolve, wait))
    onWait?.()
    return send()
  }
}
