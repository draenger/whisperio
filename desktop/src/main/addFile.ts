import { refusedByContent } from '../shared/soundFile'
import { saveRecording, type RecordingEntry } from './recordingStore'
import { loadSettings } from './settingsManager'
import { chosenProviders } from './stt/chosen'

/** A file of the user becomes a recording that waits to be transcribed. The window has read it, so no path comes here. */
export async function addSoundFile(sent: unknown, seconds: unknown): Promise<RecordingEntry> {
  if (!(sent instanceof Uint8Array)) throw new TypeError('The file did not arrive.')
  const bytes = Buffer.from(sent.buffer, sent.byteOffset, sent.byteLength)
  const refused = refusedByContent(bytes)
  if (refused) throw new Error(refused)
  const duration = typeof seconds === 'number' && seconds > 0 && Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : 0
  return saveRecording(bytes, { duration, provider: chosenProviders(loadSettings())[0] ?? 'openai', audioWentTo: [], fromFile: true })
}
