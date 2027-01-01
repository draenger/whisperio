import { resolve, sep } from 'path'
import { fileURLToPath } from 'url'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'

// Helpers (no electron import at runtime) that validate renderer-supplied IPC input.
// Defense in depth: a compromised renderer must not be able to steer file paths
// or call sensitive handlers from a foreign frame.

/** Folder with our bundled pages: out/renderer, next to the out/main bundle this runs from. */
const RENDERER_ROOT = resolve(__dirname, '../renderer')

/** True when a file:// URL points inside `root`. Compares decoded paths, so spaces and accents in the install path are fine. */
function isFileInside(url: string, root: string): boolean {
  let file: string
  try {
    file = resolve(fileURLToPath(url)) // throws on malformed URLs and encoded slashes
  } catch {
    return false
  }
  const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
  return norm(file).startsWith(norm(resolve(root) + sep))
}

/**
 * True for our own renderer pages: the bundled files, or the Vite dev server.
 * Not every file:// URL is ours: an HTML file dropped on a window navigates there
 * and would otherwise get the preload bridge, including the user's API keys.
 */
export function isTrustedAppUrl(
  url: string | undefined | null,
  devUrl?: string | undefined,
  rendererRoot: string = RENDERER_ROOT
): boolean {
  if (!url) return false
  if (url.startsWith('file:')) return isFileInside(url, rendererRoot)
  if (devUrl) {
    // Compare on a boundary so http://localhost:5173.evil.com does not match http://localhost:5173.
    if (url === devUrl) return true
    const base = devUrl.endsWith('/') ? devUrl : devUrl + '/'
    if (url.startsWith(base)) return true
  }
  return false
}

export interface SenderLike {
  senderFrame?: { url?: string | null } | null
  sender?: { getURL?: () => string } | null
}

/** Throws unless the IPC event originates from one of our own frames. */
export function assertTrustedSender(event: SenderLike, devUrl: string | undefined = process.env['ELECTRON_RENDERER_URL']): void {
  let url: string | null | undefined
  try {
    url = event?.senderFrame?.url ?? event?.sender?.getURL?.()
  } catch {
    url = undefined
  }
  if (!isTrustedAppUrl(url, devUrl)) {
    throw new Error('IPC call rejected: untrusted sender')
  }
}

// Wrap an ipcMain.handle callback so it only runs for calls from our own frames
// (rejects with 'untrusted sender' otherwise). Generic in the argument tuple so
// handler parameter types are preserved.
export function guard<A extends unknown[], R>(
  fn: (event: IpcMainInvokeEvent, ...args: A) => R
): (event: IpcMainInvokeEvent, ...args: A) => R {
  return (event, ...args) => {
    assertTrustedSender(event)
    return fn(event, ...args)
  }
}

// Same for fire-and-forget ipcMain.on listeners: untrusted senders are dropped.
export function guardOn<A extends unknown[]>(
  fn: (event: IpcMainEvent, ...args: A) => void
): (event: IpcMainEvent, ...args: A) => void {
  return (event, ...args) => {
    try {
      assertTrustedSender(event)
    } catch (err) {
      console.warn(`[Whisperio] ${(err as Error).message}`)
      return
    }
    fn(event, ...args)
  }
}

export interface SanitizedRecordingUpdate {
  status?: 'completed' | 'failed' | 'pending'
  transcription?: string
  error?: string
  category?: string
}

export const MAX_TRANSCRIPTION = 5_000_000
const MAX_CATEGORY_ID = 64
const MAX_ERROR = 20_000
const STATUSES = ['completed', 'failed', 'pending']

/**
 * Reduce a renderer-supplied recordings:update payload to the fields the UI
 * legitimately edits (status, transcription, error). Everything else
 * (filepath, filename, id, size, timestamps, segments, ...) is dropped.
 */
export function sanitizeRecordingUpdate(updates: unknown): SanitizedRecordingUpdate {
  const out: SanitizedRecordingUpdate = {}
  if (!updates || typeof updates !== 'object') return out
  const u = updates as Record<string, unknown>
  if (typeof u.status === 'string' && STATUSES.includes(u.status)) {
    out.status = u.status as SanitizedRecordingUpdate['status']
  }
  if (typeof u.transcription === 'string' && u.transcription.length <= MAX_TRANSCRIPTION) {
    out.transcription = u.transcription
  }
  if ('error' in u && (u.error === undefined || (typeof u.error === 'string' && u.error.length <= MAX_ERROR))) {
    out.error = u.error as string | undefined
  }
  // Empty = no category.
  if (typeof u.category === 'string' && u.category.length <= MAX_CATEGORY_ID) out.category = u.category || undefined
  return out
}
