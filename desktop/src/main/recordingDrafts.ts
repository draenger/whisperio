import { app } from 'electron'
import { writeFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync } from 'fs'
import { join } from 'path'
import { decryptAudio, encryptAudio } from './audioVault'
import { dataKeyFileExists, getDataKeyForDecrypt, getDataKeyForEncrypt } from './dataVault'
import { generateId, getHistoryEncryptionStatus, getRecording, historyIsSealed, saveRecording } from './recordingStore'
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
  /** Milliseconds of pauses, always ten digits: it is written again in place, in front of the audio. */
  paused?: string
}
interface OpenDraft {
  header: DraftHeader
  path: string
  fd: number | null
  frames: number
  /** A write failed (full disk). Nothing may follow a gap, but the id stays reserved for the finished recording. */
  stopped: boolean
}

export const INTERRUPTED_MESSAGE = 'Interrupted before it was transcribed. The audio is safe: choose Transcribe again.'
/** Same limit as useDictation: anything shorter holds no speech. */
const MIN_AUDIO_BYTES = 1000
const SUFFIX = '.part'
const DELETE_MARK = '.delete'

/** Drafts of this run, by dictation session. */
const drafts = new Map<number, OpenDraft>()
/** What releaseDraft() left on disk, by session. */
const released = new Map<number, string>()

function draftsDir(): string {
  return join(app.getPath('userData'), 'drafts')
}

const digits = (ms: number): string => String(Math.round(ms)).padStart(10, '0')
const frameId = (id: string, n: number): string => `${id}|${n}`

export function startDraft(sessionId: number, kind: DraftKind, provider: string): void {
  try {
    const header: DraftHeader = { id: generateId(), kind, provider, startedAt: Date.now(), sealed: historyIsSealed(), paused: digits(0) }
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

/** How long the recording was paused in all, so that a recovered one does not count the pauses as its length. */
export function notePaused(sessionId: number, ms: number): void {
  const d = drafts.get(sessionId)
  if (!d) return
  d.header = { ...d.header, paused: digits(ms) }
  if (d.fd === null || d.stopped) return
  try {
    writeSync(d.fd, JSON.stringify(d.header), 0) // as long as before, so nothing moves
  } catch (err) {
    console.error('[Whisperio] The pause was not written down:', (err as NodeJS.ErrnoException).code ?? 'error')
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
  if (d.frames > 0) {
    released.set(sessionId!, d.path)
    return true
  }
  secureDeleteFile(d.path)
  return false
}

/** False when another program holds the file. The next start then deletes it instead of making a recording of it. */
function deleteForGood(path: string): boolean {
  if (secureDeleteFile(path) !== 'failed') return true
  try { writeFileSync(path + DELETE_MARK, '') } catch { /* then it comes back as a recording, and can be deleted there */ }
  return false
}

/** "Save recordings" was switched off: no part of a dictation may stay on disk, in progress or left over. */
export function dropDictationDrafts(): void {
  for (const [sessionId, d] of [...drafts]) if (d.header.kind === 'dictation') dropDraft(sessionId)
  for (const path of leftovers()) if (readHeader(path)?.header.kind !== 'conversation') deleteForGood(path)
}

function reopenEmpty(d: OpenDraft): void {
  if (d.fd !== null) {
    try { closeSync(d.fd) } catch { /* already closed */ }
  }
  d.fd = null
  d.frames = 0
}

/** Writes `audio` as the first piece. A draft that cannot be written stops; the recording itself goes on. */
function writeAgain(d: OpenDraft, audio: Buffer | undefined): boolean {
  if (!audio?.length) return true
  try {
    writeFrame(d, audio)
    return true
  } catch (err) {
    console.error('[Whisperio] Safety copy could not be written again:', (err as NodeJS.ErrnoException).code ?? 'error')
    reopenEmpty(d)
    if (existsSync(d.path)) secureDeleteFile(d.path)
    return false
  }
}

function audioOf(path: string): Buffer | undefined {
  try { return readDraft(path)?.audio } catch { return undefined }
}

/** History encryption was switched on: no readable part may stay on disk, in progress or left over. Returns how many did. */
export function sealDrafts(): number {
  let readable = 0
  const open = [...drafts.values()]
  const left = leftovers().flatMap((path): OpenDraft[] => {
    const header = readHeader(path)?.header
    return header ? [{ header, path, fd: null, frames: 0, stopped: false }] : []
  })
  for (const d of [...open, ...left]) {
    if (d.header.sealed) continue
    const plain = d.path
    const audio = existsSync(plain) ? audioOf(plain) : undefined
    reopenEmpty(d)
    d.header = { ...d.header, sealed: true }
    d.path = plain.replace(SUFFIX, `.sealed${SUFFIX}`)
    const written = writeAgain(d, audio)
    if (existsSync(plain) && secureDeleteFile(plain) === 'failed') readable++ // sealed or not, the readable copy must go
    // On a full disk the sealed copy only fits where the readable one was.
    if (!written && !writeAgain(d, audio)) d.stopped = true
  }
  for (const d of left) reopenEmpty(d)
  return readable
}

/**
 * "Delete all" destroys the key of the encrypted history, but a recording in progress goes on. Reads the
 * sealed drafts while the key exists; the returned function writes them again under the new one.
 */
export function rekeyOpenDrafts(): () => void {
  const kept = [...drafts.values()].filter((d) => d.header.sealed && d.fd !== null).map((d) => ({ d, audio: audioOf(d.path) }))
  return () => {
    for (const { d, audio } of kept) {
      reopenEmpty(d)
      secureDeleteFile(d.path)
      if (!audio || !writeAgain(d, audio)) d.stopped = true
    }
  }
}

/** The recording is safe in the history, or the user threw it away. */
export function dropDraft(sessionId: number): void {
  const path = closeDraft(sessionId)?.path ?? released.get(sessionId)
  released.delete(sessionId)
  if (path && existsSync(path)) deleteForGood(path)
}

function readHeader(path: string): { header: DraftHeader; file: Buffer; start: number } | null {
  const file = readFileSync(path)
  const eol = file.indexOf(10)
  try {
    const header = JSON.parse(file.subarray(0, eol).toString('utf8')) as DraftHeader
    if (typeof header?.id !== 'string' || typeof header.startedAt !== 'number') return null
    return { header, file, start: eol + 1 }
  } catch {
    return null
  }
}

/** Null = nothing can be read from it, ever. Throws when it may be readable later. */
function readDraft(path: string): { header: DraftHeader; audio: Buffer } | null {
  const read = readHeader(path)
  if (!read) return null
  const { header, file, start } = read
  const key = header.sealed ? getDataKeyForDecrypt() : null
  if (header.sealed && !key) {
    if (dataKeyFileExists() || getHistoryEncryptionStatus().locked) throw new Error('key unavailable')
    return null // the key was destroyed on purpose
  }
  const parts: Buffer[] = []
  for (let at = start, n = 0; at + 4 <= file.length; n++) {
    const end = at + 4 + file.readUInt32BE(at)
    if (end > file.length) break // cut off in the middle of the last write
    const body = file.subarray(at + 4, end)
    try {
      parts.push(key ? decryptAudio(key, body, frameId(header.id, n)) : body)
    } catch (err) {
      // A locked history may open later. Otherwise this piece is damaged: keep what came before it.
      if (n === 0 && getHistoryEncryptionStatus().locked) throw err
      break
    }
    at = end
  }
  return { header, audio: Buffer.concat(parts) }
}

/** Moves one draft file into the history. False = nothing worth keeping. Throws when it must stay for later. */
async function importDraft(path: string): Promise<boolean> {
  const draft = readDraft(path)
  const worthKeeping = !!draft && draft.audio.length >= MIN_AUDIO_BYTES && !getRecording(draft.header.id)
  if (worthKeeping) {
    const { id, kind, provider } = draft.header
    const written = statSync(path).mtimeMs
    // A damaged header can hold any number.
    const startedAt = draft.header.startedAt > 0 && draft.header.startedAt <= written + 60_000 ? draft.header.startedAt : Math.round(written)
    await saveRecording(draft.audio, {
      id,
      timestamp: startedAt,
      duration: Math.max(0, Math.round((written - startedAt - (Number(draft.header.paused) || 0)) / 1000)),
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
      if (existsSync(path + DELETE_MARK)) {
        if (secureDeleteFile(path) !== 'failed') secureDeleteFile(path + DELETE_MARK)
        continue
      }
      if (await importDraft(path)) recovered++
    } catch (err) {
      // Locked history or key: leave the file, the next start tries again.
      console.error('[Whisperio] Could not recover a recording yet:', (err as Error).name)
    }
  }
  return recovered
}

/** "Delete all" and "Reset history" must not leave audio behind. A recording in progress is not touched. Returns how many are still there. */
export function deleteLeftoverDrafts(): number {
  let left = 0
  for (const path of leftovers()) if (!deleteForGood(path)) left++
  return left
}
