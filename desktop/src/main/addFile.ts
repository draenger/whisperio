import { refusedByContent } from '../shared/soundFile'
import { INTERRUPTED_MESSAGE } from './recordingDrafts'
import { getRecording, saveRecording, updateRecording, type RecordingEntry } from './recordingStore'
import { isBeingTranscribed } from './reprocess'
import { loadSettings } from './settingsManager'
import { chosenProviders } from './stt/chosen'

/** A file of the user becomes a recording that waits to be transcribed. The window has read it, so no path comes here. */
// A file can claim any length, and the costs are counted by it: more than a day is not believed.
export async function addSoundFile(sent: unknown, seconds: unknown): Promise<RecordingEntry> {
  if (!(sent instanceof Uint8Array)) throw new TypeError('The file did not arrive.')
  const bytes = Buffer.from(sent.buffer, sent.byteOffset, sent.byteLength)
  const refused = refusedByContent(bytes)
  if (refused) throw new Error(refused)
  const duration = typeof seconds === 'number' && seconds > 0 && seconds <= 86_400 ? Math.round(seconds * 10) / 10 : 0
  return saveRecording(bytes, { duration, provider: chosenProviders(loadSettings())[0] ?? 'openai', audioWentTo: [], fromFile: true })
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
