import { refusedByContent } from '../shared/soundFile'
import { coerceWavArg } from './audioFormat'
import { NOTHING_RECOGNISED } from './conversationRecording'
import { INTERRUPTED_MESSAGE } from './recordingDrafts'
import { getRecording, saveRecording, saveTextOnly, updateRecording, type RecordingEntry } from './recordingStore'
import { cancellable, isBeingTranscribed } from './reprocess'
import { loadSettings } from './settingsManager'
import { throwIfCancelled } from './stt/cancel'
import { chosenProviders } from './stt/chosen'
import { transcribeAudio } from './transcribe'

/** The window has read the file, so no path comes here. */
function received(sent: unknown, seconds: unknown): { bytes: Buffer; duration: number } {
  if (!(sent instanceof Uint8Array)) throw new TypeError('The file did not arrive.')
  const bytes = Buffer.from(sent.buffer, sent.byteOffset, sent.byteLength)
  const refused = refusedByContent(bytes)
  if (refused) throw new Error(refused)
  // A file can claim any length, and the costs are counted by it: more than a day is not believed.
  return { bytes, duration: typeof seconds === 'number' && seconds > 0 && seconds <= 86_400 ? Math.round(seconds * 10) / 10 : 0 }
}

/** A file of the user becomes a recording that waits to be transcribed. */
export async function addSoundFile(sent: unknown, seconds: unknown): Promise<RecordingEntry> {
  const { bytes, duration } = received(sent, seconds)
  return saveRecording(bytes, { duration, provider: chosenProviders(loadSettings())[0] ?? 'openai', audioWentTo: [], fromFile: true })
}

/** For cancelReprocess. Only one file is transcribed at a time. */
export const UNSAVED_FILE = 'file'

/**
 * For who keeps no recordings: the sound is never written to the disk, and the text only when they keep that.
 * After a failure there is nothing to try again with here, but the file is where it was.
 */
export async function transcribeUnsavedFile(sent: unknown, seconds: unknown, wavArg: unknown): Promise<{ text: string; inHistory: boolean }> {
  const { bytes, duration } = received(sent, seconds)
  const wav = coerceWavArg(wavArg)
  const wentTo: string[] = []
  const text = (await cancellable(UNSAVED_FILE, async () => {
    const all = await transcribeAudio(bytes, 'file.webm', null, wav && { buffer: wav, filename: 'audio.wav' }, {
      ofTheUser: true, seconds: duration, onAsk: (place) => { if (!wentTo.includes(place)) wentTo.push(place) }
    })
    throwIfCancelled() // the cleanup gives the raw text when it is cancelled, and "Delete all" cancels too
    return all
  })).trim()
  if (!text) throw new Error(NOTHING_RECOGNISED)
  const settings = loadSettings()
  if (!settings.keepText) return { text, inHistory: false }
  // The text is shown either way.
  const inHistory = await saveTextOnly({ text, duration, provider: chosenProviders(settings)[0] ?? 'openai', audioWentTo: wentTo }).then(() => true, (err) => {
    console.error('[Whisperio] The text was not added to the history:', err instanceof Error ? err.name : 'Error')
    return false
  })
  return { text, inHistory }
}

/**
 * The window prepares the sound for a local model after it was added. When it is closed meanwhile, nobody asks for
 * the text any more. True when the entry said "Processing..." for nothing, and now says what to do.
 */
export async function leftWaiting(id: string): Promise<boolean> {
  if (isBeingTranscribed(id) || getRecording(id)?.status !== 'pending') return false
  await updateRecording(id, { status: 'failed', error: INTERRUPTED_MESSAGE })
  return true
}
