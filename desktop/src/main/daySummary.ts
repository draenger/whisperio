import { aiServerKeyFor, hostOf, ownAiServer, undecidedAiServer } from '../shared/aiServer'
import { isOnDeviceBaseUrl } from '../shared/onDevice'
import { serverOrigin } from '../shared/serverOrigin'
import { buildCleanupCandidates } from './cleanup'
import { selectProvider } from './llm/provider'
import { dayOf, hasText, timeOf } from './noteFiles'
import { summarizeNotes } from './postprocess'
import { getRecordings, saveDigest, type DayDigest } from './recordingStore'
import { getEffectiveSettings } from './secure/keyAccessor'
import { saveSettings, type AppSettings } from './settingsManager'

/** The summary of a day by the AI provider for cleanup. Made only when the user asks for it, never by itself. */

export type DaySummaryResult =
  | { status: 'done'; digest: DayDigest }
  /** The user has not agreed yet that the text goes to this recipient. Nothing was sent. */
  | { status: 'confirm'; recipient: string; count: number }
  | { status: 'error'; message: string }

/** About 50 000 tokens. More than that no model here takes, and a part of a day would pass for the whole. */
const MAX_CHARS = 200_000
/** About 5 000 tokens: a small model may refuse that much. */
const LONG_CHARS = 20_000
const TIMEOUT_MS = 120_000

/** Who gets the text, by a name the user knows. `onDevice` = it does not leave this computer. */
export function aiRecipient(settings: AppSettings): { name: string; onDevice: boolean } {
  if (settings.aiProvider === 'anthropic') return { name: 'Anthropic', onDevice: false }
  if (settings.aiProvider === 'replicate') return { name: 'Replicate', onDevice: false }
  const server = ownAiServer(settings)
  if (server) return { name: hostOf(server), onDevice: isOnDeviceBaseUrl(server) }
  if (settings.aiProvider !== 'local') return { name: 'OpenAI', onDevice: false }
  // No address: the app's own server on this computer. One that cannot be read is never used.
  return serverOrigin(settings.aiBaseUrl)
    ? { name: hostOf(serverOrigin(settings.aiBaseUrl)), onDevice: false }
    : { name: 'this computer', onDevice: true }
}

const running = new Set<string>()
/** Who the user was asked about, by day. A yes counts only as the answer to that question, and only once. */
const asked = new Map<string, string>()
/** Test hook. */
export const __forgetQuestionsForTests = (): void => asked.clear()
const error = (message: string): DaySummaryResult => ({ status: 'error', message })

/** `agreed` is the recipient the user has just agreed to. It counts only for that one, and is remembered. */
export async function summarizeDay(day: unknown, agreed?: unknown): Promise<DaySummaryResult> {
  if (typeof day !== 'string') return error('No day was chosen.')
  const settings = getEffectiveSettings()
  if (!settings.cleanupEnabled) return error('Turn on AI cleanup in Settings, Providers to use this.')
  const undecided = undecidedAiServer(settings)
  if (undecided) return error(`Choose in Settings, Providers, which key ${hostOf(undecided)} gets. Until then nothing is sent there.`)

  const notes = getRecordings().filter((r) => hasText(r) && dayOf(new Date(r.timestamp)) === day).reverse()
  if (notes.length === 0) return error('There is no text from this day.')

  const to = aiRecipient(settings)
  // The whole address, not the name on the button: https and http on one host are two recipients.
  const recipient = ownAiServer(settings) || to.name
  if (!to.onDevice && settings.summaryRecipient !== recipient) {
    const answered = asked.get(day) === recipient && agreed === to.name
    asked.set(day, recipient)
    if (!answered) return { status: 'confirm', recipient: to.name, count: notes.length }
    asked.delete(day)
    saveSettings({ summaryRecipient: recipient })
  }

  const text = notes.map((r) => `[${timeOf(new Date(r.timestamp))}] ${r.transcription!.trim()}`).join('\n\n')
  if (text.length > MAX_CHARS) return error('There is too much text from this day for one summary.')
  if (running.has(day)) return error('This day is being summarized already.')
  running.add(day)
  try {
    // By name: with none set the first one with a key would be taken, and that is not who the user agreed to.
    const aiProvider = settings.aiProvider || 'openai'
    const provider = await selectProvider({ ...settings, aiProvider }, buildCleanupCandidates(settings))
    const result = await summarizeNotes(text, day, provider, AbortSignal.timeout(TIMEOUT_MS))
    if (!provider || !result.ok) return error(`${to.onDevice ? 'The local model' : to.name} did not give a summary. ${hint(settings)}${text.length > LONG_CHARS ? ' This day has a lot of text, which may be more than the model takes.' : ''}`)
    // The chosen one was away and the model on this computer answered.
    const by = provider.id === aiProvider ? to.name : 'this computer'
    const digest: DayDigest = { text: result.text, at: Date.now(), by, from: notes.map((r) => r.id) }
    if (!(await saveDigest(day, digest))) return error('A recording of this day was deleted meanwhile. Please try again.')
    return { status: 'done', digest }
  } catch (err) {
    console.error('[Whisperio] The day was not summarized:', err instanceof Error ? err.name : 'Error')
    return error('The summary was not saved. Please try again.')
  } finally {
    running.delete(day)
  }
}

function hint(s: AppSettings): string {
  if (ownAiServer(s) || s.aiProvider === 'local') return aiServerKeyFor(s) ? 'Check that it is running and that its key is right.' : 'Check that it is running.'
  return 'Check the connection and the key in Settings, Providers.'
}
