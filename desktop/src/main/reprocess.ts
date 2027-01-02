import { coerceWavArg } from './audioFormat'
import type { DictationContext } from './context'
import { AUDIO_GONE_MESSAGE, NOTHING_RECOGNISED, transcribeStoredConversation } from './conversationRecording'
import { deleteAudio, getRecording, getRecordingAudio, updateRecording, type RecordingEntry } from './recordingStore'
import { loadSettings, type ProviderId } from './settingsManager'
import { withSignal } from './stt/cancel'
import { pickedEngine } from './stt/chosen'
import { transcribeAudio } from './transcribe'

const running = new Map<string, AbortController>()

export const isBeingTranscribed = (id: string): boolean => running.has(id)

/** What is deleted must not go on being sent. */
export const cancelAllReprocess = (): void => running.forEach((controller) => controller.abort())

/** Ends the request. A recording without a text then says that it was cancelled, and can be transcribed again. */
export const cancelReprocess = (id: unknown): void => running.get(String(id))?.abort()

/**
 * "Re-transcribe": runs a stored recording through the current provider chain again, or through the one engine
 * the user picked (`only`). Throws, and changes nothing, when that gives no text and there is one from an earlier attempt.
 */
export async function reprocessRecording(id: string, wavArg?: unknown, only?: unknown): Promise<RecordingEntry | null> {
  const engine = pickedEngine(only)
  // Settings and the recordings window each have a button for it.
  if (running.has(id)) throw new Error('This recording is already being transcribed.')
  const controller = new AbortController()
  running.set(id, controller)
  try {
    return await withSignal(controller.signal, () => reprocess(id, wavArg, engine))
  } finally {
    running.delete(id)
  }
}

async function reprocess(id: string, wavArg: unknown, only: ProviderId | undefined): Promise<RecordingEntry | null> {
  const entry = getRecording(id)
  if (!entry) return null
  if (entry.provider === 'conversation') return transcribeStoredConversation(id, ...(only ? [only] : []))

  let audioBuffer: Buffer | null
  try {
    audioBuffer = getRecordingAudio(id)
  } catch (err) {
    return updateRecording(id, {
      status: 'failed',
      error: err instanceof Error ? err.message : 'Audio could not be decrypted'
    })
  }

  try {
    if (!audioBuffer) throw new Error(AUDIO_GONE_MESSAGE)
    // Context-aware tone (v1.5 Work Item B): reuse the ORIGINAL recording's
    // captured context, never a live snapshot of whatever's in the
    // foreground right now (which could be the Settings window itself, since
    // reprocess is triggered from RecordingsPanel).
    const context: DictationContext | null = entry.recordedProcessName
      ? { processName: entry.recordedProcessName, windowTitle: entry.recordedWindowTitle ?? '' }
      : null
    // The window sends a WAV copy along when a local model is in the chain (audioFormat.ts).
    const wavBuffer = coerceWavArg(wavArg)
    const wav = wavBuffer ? { buffer: wavBuffer, filename: 'audio.wav' } : null
    const text = await transcribeAudio(audioBuffer, entry.filename, context, wav, {
      recordingId: id, ...(only ? { only } : {}), ...(entry.fromFile ? { ofTheUser: true, seconds: entry.duration } : {})
    })
    if (!text.trim()) {
      if (entry.transcription) throw new Error(NOTHING_RECOGNISED)
      return updateRecording(id, { status: 'completed', transcription: '', error: NOTHING_RECOGNISED })
    }
    const done = await updateRecording(id, { status: 'completed', transcription: text, originalText: undefined, error: undefined, ...(only ? { provider: only } : {}) })
    // Who keeps no recordings keeps no copy of a file either. It was needed until there was a text.
    if (entry.fromFile && !loadSettings().saveRecordings) {
      // The text is there: a file that another program holds must not turn it into a failure.
      await deleteAudio(id).catch((err) => console.error('[Whisperio] The copy of a file was not deleted:', (err as NodeJS.ErrnoException).code))
    }
    return done
  } catch (err) {
    // A text from an earlier attempt is worth more than the news that this one failed.
    if (entry.transcription) throw err
    const message = err instanceof Error ? err.message : String(err)
    return updateRecording(id, { status: 'failed', error: message })
  }
}
