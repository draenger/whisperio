import { aiServerKeyFor, hostOf, ownAiServer, undecidedAiServer } from '../shared/aiServer'
import { allCategories, categoryNamed, type CustomCategory } from '../shared/categories'
import { isOnDeviceBaseUrl } from '../shared/onDevice'
import { serverOrigin } from '../shared/serverOrigin'
import { daysIn, isWeek } from '../shared/week'
import { buildCleanupCandidates } from './cleanup'
import { selectProvider } from './llm/provider'
import { dayOf, hasText, timeOf } from './noteFiles'
import { sortNotes, summarizeNotes } from './postprocess'
import { fillCategories, getRecordings, saveDigest, type DayDigest, type RecordingEntry } from './recordingStore'
import { getEffectiveSettings } from './secure/keyAccessor'
import { saveSettings, type AppSettings } from './settingsManager'

/** What the AI provider for cleanup does with the text of a day or a week (shared/week.ts). Only when the user asks for it, never by itself. */

type NotDone =
  /** The user has not agreed yet that the text goes to this recipient. Nothing was sent. */
  | { status: 'confirm'; recipient: string; count: number }
  | { status: 'error'; message: string }
export type DaySummaryResult = { status: 'done'; digest: DayDigest } | NotDone
/** `sorted` = how many recordings got a category. */
export type DaySortResult = { status: 'done'; sorted: number } | NotDone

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
/** Who the user was asked about, by job and day. A yes counts only as the answer to that question, and only once. */
const asked = new Map<string, string>()
/** Test hook. */
export const __forgetQuestionsForTests = (): void => asked.clear()
const error = (message: string): NotDone => ({ status: 'error', message })

interface Job { settings: AppSettings; notes: RecordingEntry[]; to: { name: string; onDevice: boolean }; period: 'day' | 'week' }

/** Everything that has to be true before the text of a day may leave. `agreed` counts only for the recipient it names. */
function prepare(kind: 'summary' | 'sort', day: unknown, agreed: unknown, wanted: (r: RecordingEntry) => boolean, nothing: string): Job | NotDone {
  const days = daysIn(day)
  if (!days) return error('No day was chosen.')
  const period = isWeek(day as string) ? 'week' : 'day'
  const settings = getEffectiveSettings()
  if (!settings.cleanupEnabled) return error('Turn on AI cleanup in Settings, Providers to use this.')
  const undecided = undecidedAiServer(settings)
  if (undecided) return error(`Choose in Settings, Providers, which key ${hostOf(undecided)} gets. Until then nothing is sent there.`)

  const notes = getRecordings().filter((r) => hasText(r) && days.includes(dayOf(new Date(r.timestamp))) && wanted(r)).reverse()
  if (notes.length === 0) return error(nothing)
  if (notes.reduce((sum, r) => sum + r.transcription!.length, 0) > MAX_CHARS) return error(`There is too much text from this ${period} to send at once.`)

  const to = aiRecipient(settings)
  // The whole address, not the name on the button: https and http on one host are two recipients.
  const recipient = ownAiServer(settings) || to.name
  if (!to.onDevice && settings.summaryRecipient !== recipient) {
    const question = `${kind} ${day}`
    const answered = asked.get(question) === recipient && agreed === to.name
    asked.set(question, recipient)
    if (!answered) return { status: 'confirm', recipient: to.name, count: notes.length }
    asked.delete(question)
    saveSettings({ summaryRecipient: recipient })
  }
  return { settings, notes, to, period }
}

/** One thing at a time per day, whichever window asks. */
async function once<T>(day: string, work: () => Promise<T | NotDone>): Promise<T | NotDone> {
  if (running.has(day)) return error('The AI is working on this already.')
  running.add(day)
  try {
    return await work()
  } catch (err) {
    console.error('[Whisperio] The day was not processed:', err instanceof Error ? err.name : 'Error')
    return error('The result was not saved. Please try again.')
  } finally {
    running.delete(day)
  }
}

const noAnswer = ({ settings, to, notes, period }: Job, what: string): NotDone => {
  const long = notes.reduce((sum, r) => sum + r.transcription!.length, 0) > LONG_CHARS
  return error(`${to.onDevice ? 'The local model' : to.name} did not ${what}. ${hint(settings)}${long ? ` This ${period} has a lot of text, which may be more than the model takes.` : ''}`)
}

/** By name: with none set the first one with a key would be taken, and that is not who the user agreed to. */
const chosenProvider = (settings: AppSettings): ReturnType<typeof selectProvider> =>
  selectProvider({ ...settings, aiProvider: settings.aiProvider || 'openai' }, buildCleanupCandidates(settings))

/** `agreed` is the recipient the user has just agreed to. It is remembered. */
export async function summarizeDay(day: unknown, agreed?: unknown): Promise<DaySummaryResult> {
  const job = prepare('summary', day, agreed, () => true, 'There is no text from this time.')
  if ('status' in job) return job
  const { settings, notes, to, period } = job
  return once<DaySummaryResult>(day as string, async () => {
    const when = (d: Date): string => (period === 'week' ? `${dayOf(d)} ${timeOf(d)}` : timeOf(d))
    const text = notes.map((r) => `[${when(new Date(r.timestamp))}] ${r.transcription!.trim()}`).join('\n\n')
    const provider = await chosenProvider(settings)
    const result = await summarizeNotes(text, (day as string).replace('week-', ''), period, provider, AbortSignal.timeout(TIMEOUT_MS))
    if (!provider || !result.ok) return noAnswer(job, 'give a summary')
    // The chosen one was away and the model on this computer answered.
    const by = provider.id === (settings.aiProvider || 'openai') ? to.name : 'this computer'
    const digest: DayDigest = { text: result.text, at: Date.now(), by, from: notes.map((r) => r.id) }
    if (!(await saveDigest(day as string, digest))) return error(`A recording of this ${period} was deleted meanwhile. Please try again.`)
    return { status: 'done', digest }
  })
}

/** Gives a category to the recordings of a day that have none. Never changes one that the user chose. */
export async function sortDay(day: unknown, agreed?: unknown): Promise<DaySortResult> {
  const job = prepare('sort', day, agreed, (r) => !r.category, 'Every recording of this day has a category.')
  if ('status' in job) return job
  if (job.period !== 'day') return error('No day was chosen.')
  const { settings, notes } = job
  return once<DaySortResult>(day as string, async () => {
    const categories = allCategories(settings.customCategories)
    const text = notes.map((r, i) => `[${i + 1}] ${r.transcription!.trim()}`).join('\n\n')
    const provider = await chosenProvider(settings)
    const result = await sortNotes(text, categories.map((c) => c.label), provider, AbortSignal.timeout(TIMEOUT_MS))
    if (!provider || !result.ok) return noAnswer(job, 'answer')
    const found = readSorting(result.text, notes.map((r) => r.id), settings.customCategories)
    if (!found) return error('The answer of the AI could not be read. Nothing was changed.')
    return { status: 'done', sorted: await fillCategories(found) }
  })
}

/** Recording id -> category id. Unknown notes and categories are left out; null when it is not an answer at all. */
export function readSorting(answer: string, ids: string[], custom: CustomCategory[]): Map<string, string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const found = new Map<string, string>()
  for (const [number, label] of Object.entries(parsed)) {
    const id = /^\d+$/.test(number) ? ids[Number(number) - 1] : undefined
    const category = typeof label === 'string' ? categoryNamed(label, custom) : undefined
    if (id && category) found.set(id, category.id)
  }
  return found
}

function hint(s: AppSettings): string {
  if (ownAiServer(s) || s.aiProvider === 'local') return aiServerKeyFor(s) ? 'Check that it is running and that its key is right.' : 'Check that it is running.'
  return 'Check the connection and the key in Settings, Providers.'
}
