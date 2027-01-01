import { transcriptText } from './dictation/conversation'
import { getRecording, getRecordingAudio, updateRecording, type RecordingEntry } from './recordingStore'
import type { ProviderId } from './settingsManager'
import { transcribeConversation } from './transcribe'

export const AUDIO_GONE_MESSAGE = 'The audio file of this recording is not on this computer any more, so it cannot be transcribed again.'
export const NOTHING_RECOGNISED = 'No speech was recognised'

/**
 * Transcribe a conversation that is already in the history. The audio is stored first and transcribed
 * second, so a provider that never answers cannot take the recording with it.
 */
export async function transcribeStoredConversation(id: string, only?: ProviderId): Promise<RecordingEntry | null> {
  const entry = getRecording(id)
  if (!entry) return null
  try {
    const audio = getRecordingAudio(id)
    if (!audio) throw new Error(AUDIO_GONE_MESSAGE)
    const { segments, text } = await transcribeConversation(audio, entry.filename, only, id)
    const transcription = segments.length > 0 ? transcriptText(segments, entry.speakerNames ?? {}) : text
    const nothing = !transcription.trim()
    if (nothing && entry.transcription) throw new Error(NOTHING_RECOGNISED)
    return await updateRecording(id, {
      status: 'completed',
      segments,
      transcription: nothing ? '' : transcription,
      originalText: undefined,
      error: nothing ? NOTHING_RECOGNISED : undefined
    })
  } catch (err) {
    // Same rule as reprocess.ts: a failed second attempt does not hide the text of the first.
    if (entry.transcription) throw err
    return updateRecording(id, { status: 'failed', error: err instanceof Error ? err.message : String(err) })
  }
}
