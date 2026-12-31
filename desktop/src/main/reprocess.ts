import { coerceWavArg } from './audioFormat'
import type { DictationContext } from './context'
import { AUDIO_GONE_MESSAGE, transcribeStoredConversation } from './conversationRecording'
import { getRecording, getRecordingAudio, updateRecording, type RecordingEntry } from './recordingStore'
import { transcribeAudio } from './transcribe'

/** "Re-transcribe": runs a stored recording through the current provider chain again. */
export async function reprocessRecording(id: string, wavArg?: unknown): Promise<RecordingEntry | null> {
  const entry = getRecording(id)
  if (!entry) return null
  if (entry.provider === 'conversation') return transcribeStoredConversation(id)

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
    const text = await transcribeAudio(audioBuffer, entry.filename, context, wav)
    return updateRecording(id, { status: 'completed', transcription: text, error: undefined })
  } catch (err) {
    // A text from an earlier attempt is worth more than the news that this one failed.
    if (entry.transcription) throw err
    const message = err instanceof Error ? err.message : String(err)
    return updateRecording(id, { status: 'failed', error: message })
  }
}
