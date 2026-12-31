import { app } from 'electron'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync } from 'fs'
import { join } from 'path'
import { decryptAudio, encryptAudio } from './audioVault'
import { getDataKeyForDecrypt, getDataKeyForEncrypt } from './dataVault'
import { generateId, getRecording, historyIsSealed, saveRecording } from './recordingStore'
import { secureDeleteFile } from './secureDelete'

/**
 * A recording in progress, written to disk as it is made, so that quitting, a crash or an unplugged
 * screen cannot lose it. The draft is deleted once the finished recording is in the history; whatever
 * is still here at the next start becomes a recording that can be transcribed again.
 *
 * File: one JSON line (no content, only id/kind/provider/time), then frames of u32 length + bytes.
 * With history encryption on every frame is sealed, bound to the draft and its position.
 */

export type DraftKind = 'dictation' | 'conversation'
interface DraftHeader {
  id: string
  kind: DraftKind
  provider: string
  startedAt: number
  sealed: boolean
}
interface OpenDraft {
  header: DraftHeader
  path: string
  fd: number | null
  frames: number
  /** A write failed (full disk). Nothing may follow a gap, but the id stays reserved for the finished recording. */
  stopped: boolean
}

export const INTERRUPTED_MESSAGE = 'Interrupted before it was transcribed. The audio is safe: choose Re-transcribe.'
/** Same limit as useDictation: anything shorter holds no speech. */
const MIN_AUDIO_BYTES = 1000
const SUFFIX = '.part'

/** Drafts of this run, by dictation session. */
const drafts = new Map<number, OpenDraft>()

function draftsDir(): string {
  return join(app.getPath('userData'), 'drafts')
}

const frameId = (id: string, n: number): string => `${id}|${n}`

export function startDraft(sessionId: number, kind: DraftKind, provider: string): void {
  try {
    const header: DraftHeader = { id: generateId(), kind, provider, startedAt: Date.now(), sealed: historyIsSealed() }
    mkdirSync(draftsDir(), { recursive: true })
    drafts.set(sessionId, { header, path: join(draftsDir(), header.id + SUFFIX), fd: null, frames: 0, stopped: false })
  } catch (err) {
    // Recording still works from memory; only the safety copy is missing.
    console.error('[Whisperio] No safety copy for this recording:', (err as NodeJS.ErrnoException).code ?? 'error')
  }
}

function writeFrame(d: OpenDraft, chunk: Buffer): void {
  if (d.fd === null) {
    d.fd = openSync(d.path, 'wx', 0o600)
    writeSync(d.fd, JSON.stringify(d.header) + '\n')
  }
  const body = d.header.sealed ? encryptAudio(getDataKeyForEncrypt(), chunk, frameId(d.header.id, d.frames)) : chunk
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  writeSync(d.fd, Buffer.concat([length, body]))
  d.frames++
}

export function appendDraft(sessionId: number, chunk: Buffer): void {
  const d = drafts.get(sessionId)
  if (!d || d.stopped) return
  try {
    writeFrame(d, chunk)
  } catch (err) {
    console.error('[Whisperio] Safety copy stopped:', (err as NodeJS.ErrnoException).code ?? 'error')
    d.stopped = true
  }
}

function closeDraft(sessionId: number): OpenDraft | undefined {
  const d = drafts.get(sessionId)
  drafts.delete(sessionId)
  if (d && d.fd !== null) {
    try { closeSync(d.fd) } catch { /* already closed */ }
  }
  return d
}

/** The id the finished recording must be saved under, so a leftover draft is never imported twice. */
export function draftId(sessionId: number | undefined): string | undefined {
  return sessionId === undefined ? undefined : drafts.get(sessionId)?.header.id
}

/**
 * The session is over but its recording did not reach the history. What was written stays on disk for the
 * next start (or for "Delete all"). Returns whether there is anything.
 */
export function releaseDraft(sessionId: number | undefined): boolean {
  const d = sessionId === undefined ? undefined : closeDraft(sessionId)
  if (!d || !existsSync(d.path)) return false
  if (d.frames > 0) return true
  secureDeleteFile(d.path)
  return false
}

/** "Save recordings" was switched off: a dictation in progress may not stay on disk either. */
export function dropDictationDrafts(): void {
  for (const [sessionId, d] of [...drafts]) if (d.header.kind === 'dictation') dropDraft(sessionId)
}

/** History encryption was switched on: replace the readable part of every open draft with a sealed one. */
export function sealOpenDrafts(): void {
  for (const d of drafts.values()) {
    if (d.header.sealed) continue
    const plain = d.path
    const written = d.fd !== null
    if (d.fd !== null) {
      try { closeSync(d.fd) } catch { /* already closed */ }
    }
    d.header = { ...d.header, sealed: true }
    d.path = plain.replace(SUFFIX, `.sealed${SUFFIX}`)
    d.fd = null
    d.frames = 0
    if (!written) continue
    try {
      const audio = readDraft(plain)?.audio
      if (audio?.length) writeFrame(d, audio)
    } catch (err) {
      console.error('[Whisperio] Safety copy could not be sealed and was removed:', (err as NodeJS.ErrnoException).code ?? 'error')
      d.stopped = true
    }
    secureDeleteFile(plain) // sealed or not, the readable copy must go
  }
}

/** The recording is safe in the history, or the user threw it away. */
export function dropDraft(sessionId: number): void {
  const d = closeDraft(sessionId)
  if (d && existsSync(d.path)) secureDeleteFile(d.path)
}

function readDraft(path: string): { header: DraftHeader; audio: Buffer } | null {
  const file = readFileSync(path)
  const eol = file.indexOf(10)
  let header: DraftHeader
  try {
    header = JSON.parse(file.subarray(0, eol).toString('utf8')) as DraftHeader
  } catch {
    return null
  }
  if (typeof header?.id !== 'string' || typeof header.startedAt !== 'number') return null
  const key = header.sealed ? getDataKeyForDecrypt() : null
  if (header.sealed && !key) throw new Error('key unavailable')
  const parts: Buffer[] = []
  for (let at = eol + 1, n = 0; at + 4 <= file.length; n++) {
    const end = at + 4 + file.readUInt32BE(at)
    if (end > file.length) break // cut off in the middle of the last write
    const body = file.subarray(at + 4, end)
    parts.push(key ? decryptAudio(key, body, frameId(header.id, n)) : body)
    at = end
  }
  return { header, audio: Buffer.concat(parts) }
}

/** Moves one draft file into the history. False = nothing worth keeping. Throws when it must stay for later. */
async function importDraft(path: string): Promise<boolean> {
  const draft = readDraft(path)
  const worthKeeping = !!draft && draft.audio.length >= MIN_AUDIO_BYTES && !getRecording(draft.header.id)
  if (worthKeeping) {
    const { id, kind, provider, startedAt } = draft.header
    await saveRecording(draft.audio, {
      id,
      timestamp: startedAt,
      duration: Math.max(0, Math.round((statSync(path).mtimeMs - startedAt) / 1000)),
      provider: kind === 'conversation' ? 'conversation' : provider,
      status: 'failed',
      error: INTERRUPTED_MESSAGE
    })
  }
  secureDeleteFile(path)
  return worthKeeping
}

/** The window that was recording is gone: keep what it had written so far. */
export async function recoverDraft(sessionId: number): Promise<boolean> {
  const d = closeDraft(sessionId)
  if (!d || !existsSync(d.path)) return false
  try {
    return await importDraft(d.path)
  } catch (err) {
    console.error('[Whisperio] Recording kept for the next start:', (err as Error).name)
    return false
  }
}

function leftovers(): string[] {
  if (!existsSync(draftsDir())) return []
  const inUse = new Set([...drafts.values()].map((d) => d.path))
  return readdirSync(draftsDir()).filter((f) => f.endsWith(SUFFIX)).map((f) => join(draftsDir(), f)).filter((p) => !inUse.has(p))
}

/** At start: turn what the last run left behind into recordings. Returns how many. */
export async function recoverLeftoverDrafts(): Promise<number> {
  let recovered = 0
  for (const path of leftovers()) {
    try {
      if (await importDraft(path)) recovered++
    } catch (err) {
      // Locked history or key: leave the file, the next start tries again.
      console.error('[Whisperio] Could not recover a recording yet:', (err as Error).name)
    }
  }
  return recovered
}

/** "Delete all" and "Reset history" must not leave audio behind. A recording in progress is not touched. */
export function deleteLeftoverDrafts(): void {
  for (const path of leftovers()) secureDeleteFile(path)
}
