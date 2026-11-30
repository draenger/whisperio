/**
 * Where to cut a running dictation into chunks for live transcription. Pure:
 * fed with the input level a few times a second. Cutting never stops the
 * recording — a long silence just means there is nothing new to send.
 */

export const LIVE_MIN_CHUNK_MS = 2500
export const LIVE_PAUSE_MS = 700
export const LIVE_MAX_CHUNK_MS = 20000
export const LIVE_MIN_VOICED_MS = 200
const SPEECH_FLOOR_DBFS = -50
const ABOVE_NOISE_DB = 10
/** The noise floor estimate may not push the threshold above ordinary speech. */
const MAX_THRESHOLD_DBFS = -32

export interface Cut {
  /** false: the chunk held no speech and must not be transcribed */
  speech: boolean
}

export interface Segmenter {
  /** Feed one level reading; returns a cut when the current chunk should end now. */
  push(levelDbfs: number, elapsedMs: number): Cut | null
  /** Whether the chunk in progress holds speech. */
  hasSpeech(): boolean
}

export function createSegmenter(): Segmenter {
  // starts low so that quiet speech counts until the room proves to be louder
  let noise = SPEECH_FLOOR_DBFS - ABOVE_NOISE_DB
  let length = 0
  let voiced = 0
  let quiet = 0
  const hasSpeech = (): boolean => voiced >= LIVE_MIN_VOICED_MS

  return {
    hasSpeech,
    push(level, elapsed) {
      const db = Number.isFinite(level) ? Math.max(level, -100) : -100
      // follow the quietest level quickly, forget it slowly
      noise = db < noise ? db : noise + Math.min(db - noise, elapsed / 1000)
      const threshold = Math.min(MAX_THRESHOLD_DBFS, Math.max(SPEECH_FLOOR_DBFS, noise + ABOVE_NOISE_DB))
      length += elapsed
      if (db >= threshold) {
        voiced += elapsed
        quiet = 0
      } else {
        quiet += elapsed
      }
      const atPause = hasSpeech() && length >= LIVE_MIN_CHUNK_MS && quiet >= LIVE_PAUSE_MS
      if (!atPause && length < LIVE_MAX_CHUNK_MS) return null
      const cut = { speech: hasSpeech() }
      length = 0
      voiced = 0
      quiet = 0
      return cut
    }
  }
}

/** RMS level of a block of samples in dBFS (-100 for digital silence). */
export function levelDbfs(samples: Float32Array): number {
  if (samples.length === 0) return -100
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100
}
