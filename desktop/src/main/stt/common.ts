import { app } from 'electron'
import type { SpeakerSegment } from '../dictation/conversation'

/** Shared by the speech-to-text clients. */

// True only in unpackaged (development) builds. Used to gate logging of
// privacy-sensitive transcript content so it never reaches production stdout.
// Guarded so it degrades to `false` (no logging) if `app` is unavailable.
export function isDev(): boolean {
  try {
    return !app.isPackaged
  } catch {
    return false
  }
}

// SECURITY: every multipart/form-data body in this file is hand-built (see
// each *Transcribe() function below) rather than going through a
// library that quotes/escapes field values — so every value interpolated
// into a `Content-Disposition` header or a form field (filename, prompt,
// language, vocabulary/keyterms, ...) MUST go through this first. `filename`
// in particular arrives from the renderer over the `dictation:transcribe` IPC
// handler (main/index.ts) with no prior validation, so a `"` or a bare CR/LF
// there could otherwise break out of `filename="..."` and inject extra
// headers or multipart parts into the outbound request. Strips CR/LF
// entirely (there is no legitimate reason a filename/prompt/vocab term needs
// a raw newline) and escapes `"` per the standard multipart quoted-string
// convention.
export function sanitizeMultipartField(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"')
}

export const STT_TIMEOUT_MS = 45_000
/** For what nobody waits in front of: a conversation, which can last an hour, and "Re-transcribe". */
export const PATIENT_TIMEOUT_MS = 15 * 60_000

export interface TranscribeResult {
  text: string
}

export interface DiarizedResult {
  segments: SpeakerSegment[]
  text: string
}
