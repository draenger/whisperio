import { AsyncLocalStorage } from 'async_hooks'

/** "Cancel" for the dictation that is being transcribed, wherever its request is. */

/** The name ends in Error, so that the history shows only the sentence (friendlyError). */
class CancelledError extends Error {
  constructor() {
    super('This transcription was cancelled.')
    this.name = 'CancelledError'
  }
}

// Every client of a provider can ask for it, without a parameter through all of them.
const current = new AsyncLocalStorage<AbortSignal>()
const running = new Map<number, AbortController>()
/** It may be cancelled before its audio gets here. */
let lastCancelled: number | null = null

/** Runs `work` so that cancelDictationRequest() with the same session ends its requests. */
export async function withCancel<T>(session: number | undefined, work: () => Promise<T>): Promise<T> {
  if (session === undefined) return work()
  if (session === lastCancelled) throw new CancelledError()
  const controller = new AbortController()
  running.set(session, controller)
  try {
    return await current.run(controller.signal, work)
  } finally {
    running.delete(session)
  }
}

/** The same for work that is no dictation and has its own button. */
export const withSignal = <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => current.run(signal, work)

export function cancelDictationRequest(session: number): void {
  lastCancelled = session
  running.get(session)?.abort()
}

export const isCancelled = (): boolean => current.getStore()?.aborted === true

export function throwIfCancelled(): void {
  if (isCancelled()) throw new CancelledError()
}

/** For a request on its way: `stop` ends it, and gets the error to fail with. */
export function onCancelled(stop: (err: Error) => void): void {
  const signal = current.getStore()
  if (signal?.aborted) stop(new CancelledError())
  else signal?.addEventListener('abort', () => stop(new CancelledError()), { once: true })
}
