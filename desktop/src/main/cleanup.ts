import { onCancelled } from './stt/cancel'
import { aiServerKeyFor, hostOf, ownAiServer, undecidedAiServer } from '../shared/aiServer'
import { notifyError } from './errorHandler'
import { AppSettings, getActiveVocabulary, type CleanupMode } from './settingsManager'
import { getEffectiveSettings } from './secure/keyAccessor'
import { OpenAICompatibleProvider, AnthropicProvider, ReplicateProvider, selectProvider, type LLMProvider } from './llm/provider'
import { getDefaultModel } from './llm/models'
import { cleanupTranscription, cleanupTranscriptionDetailed, formatTranscription, rewriteSelection, type CleanupResult } from './postprocess'
import { getServerStatus } from './localServer'
import { getRecording, updateRecording } from './recordingStore'
import { resolveToneProfile, type DictationContext } from './context'
import { TONE_PROFILE_DESCRIPTIONS } from './llm/prompts'
import { CLAUDE_TEXT_MODEL } from '../shared/claudeModels'
import { isOpenAiItself, OPENAI_TEXT_MODEL } from '../shared/openaiModels'

/** AI cleanup of transcripts, after a dictation or on request, and the rewriting behind command mode. */

// Upper bound for automatic transcript cleanup; after this the raw text is used.
export const CLEANUP_TIMEOUT_MS = 20_000
/** When the user asked for it and waits: a local model may need this long for a long text, and there is a Cancel. */
export const ASKED_TIMEOUT_MS = 120_000

/** Ended before there was an answer. The text is as it was. */
export type Stopped = 'timeout' | 'cancelled'

/** Runs until there is an answer, the time is up, or `cancel` says so, also when the provider does not listen to that. */
async function untilStopped<T>(work: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal): Promise<T | Stopped> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onCancel = (): void => {}
  const stopped = new Promise<Stopped>((resolve) => {
    const stop = (why: Stopped): void => {
      resolve(why) // first: the aborted request would look like a failure
      controller.abort()
    }
    onCancel = () => stop('cancelled')
    timer = setTimeout(() => stop('timeout'), ASKED_TIMEOUT_MS)
    if (cancel?.aborted) onCancel()
    else cancel?.addEventListener('abort', onCancel, { once: true })
  })
  try {
    const running = work(controller.signal)
    running.catch(() => {})
    return await Promise.race([stopped, running])
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
  }
}

// Default models used when the user leaves `aiModel` blank — one sensible
// choice per provider flavor rather than a single global default, since
// OpenAI/Anthropic/local-server model namespaces don't overlap.
/** For a server with OpenAI's interface at the user's own address. OpenAI itself gets OPENAI_TEXT_MODEL. */
const DEFAULT_COMPATIBLE_CLEANUP_MODEL = 'gpt-4o-mini'

// Same default as the model picker shows, so the UI never promises another model.
const DEFAULT_ANTHROPIC_CLEANUP_MODEL = getDefaultModel('anthropic')?.id ?? CLAUDE_TEXT_MODEL

const DEFAULT_LOCAL_CLEANUP_MODEL = 'local-model'

// LLM cleanup candidate on Replicate — distinct from DEFAULT_REPLICATE_MODEL
// above (STT-specific, `openai/whisper`). This is llm/models.ts's `default:
// true` entry in REPLICATE_MODELS (fast, cost-effective instruct model).
const DEFAULT_REPLICATE_CLEANUP_MODEL = 'meta/meta-llama-3-8b-instruct'

// Memoized candidate chain, keyed by a fingerprint of the settings fields
// that actually affect which providers get constructed. Each LLMProvider
// carries its own 30s AvailabilityCache (llm/provider.ts) instance-scoped —
// that cache is worthless if buildCleanupCandidates() hands back brand-new
// provider instances on every call, since every dictation/cleanup would then
// pay a fresh live reachability check. Caching here (and only invalidating
// when the fingerprint actually changes) lets the AvailabilityCache persist
// across calls the way it was designed to.
let cachedCandidates: LLMProvider[] | null = null

let cachedCandidatesFingerprint: string | null = null

function candidateFingerprint(settings: AppSettings): string {
  return JSON.stringify({
    aiProvider: settings.aiProvider ?? '',
    aiBaseUrl: settings.aiBaseUrl?.trim() || '',
    aiModel: settings.aiModel?.trim() || '',
    openaiApiKey: settings.openaiApiKey || '',
    aiServerKey: settings.aiServerKey || '',
    aiServerKeyServer: settings.aiServerKeyServer || '',
    anthropicApiKey: settings.anthropicApiKey || '',
    replicateApiKey: settings.replicateApiKey || '',
    // The local candidate's baseUrl depends on the local model server's
    // current port — include it so a server restart on a different port
    // isn't masked by a stale cached candidate.
    localPort: getServerStatus().port
  })
}

/**
 * Build the LLM candidates for transcript cleanup from settings, per the
 * DI contract in llm/provider.ts — this is the ONLY place transcribe.ts
 * decides which backends exist; `selectProvider` (STEP1) then picks one and
 * `cleanupTranscription` (this module's postprocess.ts sibling) does the
 * actual call. No inline fetch here or anywhere downstream.
 *
 * Exported (not just used internally) so COMMAND mode's
 * rewriteClipboardForCommand() below can select from the exact same
 * candidate chain as transcript cleanup — one LLM config surface for the
 * whole app, not a separate one for command-mode rewriting.
 *
 * Memoized (see cachedCandidates above) so the candidates' AvailabilityCache
 * instances persist across calls instead of being rebuilt — and their cache
 * defeated — on every dictation/cleanup invocation.
 */
/**
 * Construct one LLM candidate; a throwing constructor (bad/insecure base URL,
 * see llm/provider.ts assertSecureBaseUrl) just omits that candidate so a bad
 * AI config can never break dictation.
 */
function pushCandidate(list: LLMProvider[], make: () => LLMProvider): void {
  try {
    list.push(make())
  } catch (err) {
    console.warn('[Whisperio] Skipping LLM cleanup provider:', err instanceof Error ? err.message : String(err))
  }
}

export function buildCleanupCandidates(settings: AppSettings): LLMProvider[] {
  const fingerprint = candidateFingerprint(settings)
  if (cachedCandidates && cachedCandidatesFingerprint === fingerprint) {
    return cachedCandidates
  }

  const candidates: LLMProvider[] = []
  const baseUrl = settings.aiBaseUrl?.trim() || ''
  const model = settings.aiModel?.trim() || ''

  // The OpenAI key goes to OpenAI only. Another server has a key of its own, and an address left from another
  // choice of provider is not used here at all.
  const ownServer = !settings.aiProvider || settings.aiProvider === 'openai' ? ownAiServer(settings) : ''
  if ((settings.openaiApiKey || settings.aiProvider === 'openai') && !undecidedAiServer(settings)) {
    const typed = !settings.aiProvider || settings.aiProvider === 'openai' ? baseUrl : ''
    pushCandidate(candidates, () =>
      new OpenAICompatibleProvider({
        id: 'openai',
        baseUrl: typed || 'https://api.openai.com',
        apiKey: (ownServer ? aiServerKeyFor(settings) : settings.openaiApiKey) || undefined,
        model: model || (isOpenAiItself(typed) ? OPENAI_TEXT_MODEL : DEFAULT_COMPATIBLE_CLEANUP_MODEL)
      })
    )
  }

  if (settings.anthropicApiKey) {
    pushCandidate(candidates, () =>
      new AnthropicProvider({
        id: 'anthropic',
        apiKey: settings.anthropicApiKey,
        model: model || DEFAULT_ANTHROPIC_CLEANUP_MODEL
      })
    )
  }

  // Replicate candidate: `replicateApiKey` is shared with the STT side (see
  // settingsManager.ts's doc comment on that key) — one key unlocks both a
  // Replicate STT provider and this Replicate LLM cleanup candidate.
  if (settings.replicateApiKey) {
    pushCandidate(candidates, () =>
      new ReplicateProvider({
        id: 'replicate',
        apiKey: settings.replicateApiKey,
        model: model || DEFAULT_REPLICATE_CLEANUP_MODEL
      })
    )
  }

  // Local candidate: an offline-safe fallback (STEP1 selectProvider falls back
  // to it when the configured remote provider is unreachable), and the
  // primary candidate when aiProvider === 'local'. Default to the app's own
  // local model server's port (see localServer.ts) when the user hasn't set
  // an explicit aiBaseUrl for it.
  const localBaseUrl =
    settings.aiProvider === 'local' && baseUrl ? baseUrl : `http://127.0.0.1:${getServerStatus().port}`
  pushCandidate(candidates, () =>
    new OpenAICompatibleProvider({
      id: 'local',
      baseUrl: localBaseUrl,
      apiKey: (settings.aiProvider === 'local' && aiServerKeyFor(settings)) || undefined,
      model: model || DEFAULT_LOCAL_CLEANUP_MODEL
    })
    )

  cachedCandidates = candidates
  cachedCandidatesFingerprint = fingerprint
  return candidates
}

/**
 * Test-only escape hatch: clear the memoized candidate cache. The cache is
 * keyed by a settings fingerprint, so it would otherwise leak provider
 * instances (and their real-clock AvailabilityCache state) across unrelated
 * test cases that happen to construct the same fingerprint.
 */
export function __resetCleanupCandidatesCacheForTests(): void {
  cachedCandidates = null
  cachedCandidatesFingerprint = null
  toldAboutServer = ''
}

// Tied to the dictation cycle, NOT to any single transcribeAudio() call: a
// new dictation starting while a previous one's cleanup call is still in
// flight aborts that older call. cleanupTranscription() (postprocess.ts)
// treats an aborted call as fail-soft and returns its own raw transcript, so
// the older transcribeAudio() promise still resolves normally — the
// dictation session-id check in dictation/hotkeyManager.ts is what actually
// drops the stale result from being pasted.
let activeCleanupAbort: AbortController | null = null

// Context-aware tone (v1.5 Work Item B): resolve settings.contextAwareTone +
// a captured context into the free-text register description
// buildCleanupMessages' `tone` slot expects. Off (or no context) -> '',
// which buildCleanupSystemPrompt renders as "Tone profile: (none)" — the
// exact same no-op it always was before this feature existed.
function resolveToneDescription(settings: AppSettings, context: DictationContext | null): string {
  if (!settings.contextAwareTone) return ''
  const profile = resolveToneProfile(context, settings.toneMap)
  return TONE_PROFILE_DESCRIPTIONS[profile] ?? ''
}

// ROUGH-FIRST UX (v1.4 PR2): auto-cleanup-after-STT is now gated on
// `cleanupAuto` alone (default OFF — see settingsManager.ts), NOT on
// `cleanupEnabled`. cleanupEnabled now only gates whether the on-demand
// "Clean up" action (RecordingsPanel, see cleanupOnDemand() below) is
// available at all; it has no bearing on whether cleanup runs automatically.
// The cleanupMode === 'off' check is kept as a belt-and-braces guard (a user
// could in principle have cleanupAuto on with mode 'off', though the
// settings UI doesn't offer that combination) so a stray 'off' mode can never
// reach the provider.
let toldAboutServer = ''
/** Says once per server and start of the app why there is no cleanup. True = nothing may be sent. */
function waitsForDecision(settings: AppSettings): boolean {
  const server = undecidedAiServer(settings)
  if (server && server !== toldAboutServer) {
    toldAboutServer = server
    notifyError('AI cleanup is waiting for you', `Nothing is sent to ${hostOf(server)} until you choose which key it gets. Click to choose.`, 'ai')
  }
  return !!server
}

export async function applyCleanup(settings: AppSettings, raw: string, context: DictationContext | null): Promise<string> {
  if (!settings.cleanupAuto || settings.cleanupMode === 'off' || waitsForDecision(settings)) {
    return raw
  }

  activeCleanupAbort?.abort()
  const controller = new AbortController()
  activeCleanupAbort = controller
  onCancelled(() => controller.abort())

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const run = (async (): Promise<string> => {
      const vocab = getActiveVocabulary(settings)
      const provider = await selectProvider(settings, buildCleanupCandidates(settings))
      return cleanupTranscription(raw, {
        cleanupMode: settings.cleanupMode,
        vocab,
        tone: resolveToneDescription(settings, context),
        provider,
        signal: controller.signal
      })
    })()
    run.catch(() => {})
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve(raw)
      }, CLEANUP_TIMEOUT_MS)
    })
    // Fail-soft: cleanup must never lose a good transcript.
    return await Promise.race([run, timeout]).catch(() => raw)
  } finally {
    if (timer) clearTimeout(timer)
    if (activeCleanupAbort === controller) {
      activeCleanupAbort = null
    }
  }
}

// COMMAND mode (v1.7 — dictation/hotkeyManager.ts's 'command' DictationState):
// thrown by rewriteClipboardForCommand() below when no LLM candidate is
// reachable at all. Unlike transcript cleanup (which has an acceptable no-op
// fallback — paste the raw transcript), command mode has nothing sensible to
// paste if it can't rewrite: the spoken words are an instruction, not text to
// insert, so silently pasting them (or the untouched clipboard) would be
// actively wrong. `name` is set to 'NotConfigured' so callers can recognize
// this specific case without string-matching the message.
export class NotConfiguredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotConfigured'
  }
}

/**
 * COMMAND mode: rewrite arbitrary text (the current clipboard contents, per
 * dictation/hotkeyManager.ts's command-hotkey flow) according to a spoken
 * instruction — using the SAME LLM candidate chain as transcript cleanup
 * (buildCleanupCandidates + selectProvider above), not a separate provider
 * config surface. Throws NotConfiguredError (rather than failing soft to the
 * untouched clipboard text, postprocess.ts's usual convention) when no
 * candidate is reachable — see that class's doc comment for why command mode
 * can't just no-op the way cleanup does.
 */
export async function rewriteClipboardForCommand(
  clipboardText: string,
  spokenCommand: string,
  cancel?: AbortSignal
): Promise<CleanupResult & { stopped?: Stopped }> {
  const settings = getEffectiveSettings()
  const server = undecidedAiServer(settings)
  if (server) throw new NotConfiguredError(`Choose in Settings, AI text, which key ${hostOf(server)} gets. Until then nothing is sent there.`)
  const provider = await selectProvider(settings, buildCleanupCandidates(settings))
  // OpenAI is a candidate also without a key, because a server behind its address may need none.
  const openaiWithoutKey = provider?.id === 'openai' && !ownAiServer(settings) && !settings.openaiApiKey?.trim()
  if (!provider || openaiWithoutKey) {
    throw new NotConfiguredError(
      'Command mode needs an AI provider, and none is set up. Add a key for OpenAI, Anthropic or Replicate, ' +
        'or a local model, in Settings, AI text. Your clipboard was not changed.'
    )
  }
  const result = await untilStopped((signal) => rewriteSelection(clipboardText, { command: spokenCommand, provider, signal }), cancel)
  return typeof result === 'string' ? { text: clipboardText, ok: false, stopped: result } : result
}

// ROUGH-FIRST UX (v1.4 PR2): on-demand "Clean up" action for an already-saved
// recording (RecordingsPanel), as opposed to applyCleanup() above (which only
// runs automatically, right after STT, when cleanupAuto is on). Not tied to
// the dictation-cycle abort controller above — on-demand calls are
// independent per-recording actions, not superseded by a new dictation.
export interface OnDemandCleanupRequest {
  /** Rule-based mode for the plain "Clean up (full/light)" menu item. Ignored
   * when `templateId` or `customInstruction` is set. Defaults to 'full' if
   * omitted or 'off' (an on-demand action is explicit; it should never be a
   * no-op just because the user's default auto-cleanup mode is 'off'). */
  mode?: CleanupMode
  /** Id into settings.cleanupTemplates. Takes priority over `mode`. */
  templateId?: string
  /** Free-text instruction from RecordingsPanel's "Custom instruction..."
   * field. Takes priority over both `mode` and `templateId`. */
  customInstruction?: string
}

export interface OnDemandCleanupResult extends CleanupResult {
  /** What was actually applied — 'full'/'light', a template's name, or
   * 'Custom instruction' — for display next to the result. */
  cleanedWith: string
  stopped?: Stopped
}

export async function cleanupOnDemand(
  raw: string,
  req: OnDemandCleanupRequest,
  // Context-aware tone (v1.5 Work Item B): the ORIGINAL dictation's captured
  // context (RecordingEntry.recordedProcessName/recordedWindowTitle), passed
  // in by handleRecordingsCleanup() below — never re-captured live here,
  // since an on-demand "Clean up" click can happen hours later against a
  // totally different foreground app. Only used for the mode-based (full/
  // light) branch below — template/custom-instruction cleanup
  // (buildFormatMessages) has no tone slot to feed (RAW stays RAW; tone only
  // ever applies to the rule-based rewrite).
  context: DictationContext | null = null,
  cancel?: AbortSignal
): Promise<OnDemandCleanupResult> {
  const settings = getEffectiveSettings()

  // Defensive guard: cleanupEnabled gates whether the on-demand "Clean up"
  // action exists at all (see CleanupPanel.tsx's "Enable AI cleanup" toggle
  // and RecordingsPanel.tsx, which hides the trigger button when this is
  // off). The renderer should never get here with the toggle off, but a
  // stale renderer or a future caller bypassing that UI check must not be
  // able to reach selectProvider()/an LLM call — belt-and-braces, same
  // fail-soft shape as the "unknown template" branch below.
  if (!settings.cleanupEnabled) {
    return { text: raw, ok: false, cleanedWith: 'cleanup disabled' }
  }
  if (waitsForDecision(settings)) return { text: raw, ok: false, cleanedWith: 'server key not chosen' }

  // Resolve WHAT to do (and validate it) before touching selectProvider —
  // selectProvider's availability checks hit the network, so a stale/unknown
  // templateId should fail soft immediately rather than paying for a
  // reachability check it doesn't need.
  let instruction: string | null = null
  let mode: CleanupMode | null = null
  let cleanedWith: string

  if (req.customInstruction && req.customInstruction.trim()) {
    instruction = req.customInstruction
    cleanedWith = 'Custom instruction'
  } else if (req.templateId) {
    const template = settings.cleanupTemplates.find((t) => t.id === req.templateId)
    if (!template) {
      // Stale UI state (template removed since the menu was rendered) —
      // fail-soft to raw rather than throwing.
      return { text: raw, ok: false, cleanedWith: 'unknown template' }
    }
    instruction = template.prompt
    cleanedWith = template.name
  } else {
    mode = req.mode && req.mode !== 'off' ? req.mode : 'full'
    cleanedWith = mode
  }

  const result = await untilStopped(async (signal) => {
    const provider = await selectProvider(settings, buildCleanupCandidates(settings))
    if (signal.aborted) return { text: raw, ok: false }
    if (instruction !== null) return formatTranscription(raw, { instruction, provider, signal })
    return cleanupTranscriptionDetailed(raw, {
      cleanupMode: mode as CleanupMode,
      vocab: getActiveVocabulary(settings),
      tone: resolveToneDescription(settings, context),
      provider,
      signal
    })
  }, cancel)
  return typeof result === 'string' ? { text: raw, ok: false, cleanedWith, stopped: result } : { ...result, cleanedWith }
}

/** By recording. */
const runningCleanups = new Map<string, AbortController>()
export const cancelRecordingsCleanup = (id: unknown): void => runningCleanups.get(String(id))?.abort()

/**
 * Body of the `recordings:cleanup` IPC handler, extracted out of index.ts so
 * it can be exercised directly by a test (no Electron import here — this
 * module is otherwise plain enough for `net`/`app`-free unit testing, matching
 * the rest of transcribe.ts's exports). index.ts's ipcMain.handle just calls
 * this and returns its result.
 */
export async function handleRecordingsCleanup(
  id: string,
  options: OnDemandCleanupRequest
): Promise<OnDemandCleanupResult> {
  const rec = getRecording(id)
  if (!rec?.transcription) return { text: '', ok: false, cleanedWith: 'no transcript' }
  // Context-aware tone (v1.5 Work Item B): reuse the snapshot captured at
  // recording time (see recordingStore.ts's RecordingEntry doc comment) —
  // absent on recordings saved before this feature landed or while
  // contextAwareTone was off, in which case this on-demand cleanup just runs
  // with no tone, same as always.
  const context: DictationContext | null = rec.recordedProcessName
    ? { processName: rec.recordedProcessName, windowTitle: rec.recordedWindowTitle ?? '' }
    : null
  runningCleanups.get(id)?.abort()
  const controller = new AbortController()
  runningCleanups.set(id, controller)
  const cleanedAt = Date.now() // the text it is made from: a change while the AI works is newer
  const result = await cleanupOnDemand(rec.transcription, options, context, controller.signal).finally(() => {
    if (runningCleanups.get(id) === controller) runningCleanups.delete(id)
  })
  if (result.stopped) return result // what was cleaned up before stays
  await updateRecording(id, {
    cleanedText: result.ok ? result.text : undefined,
    cleanedWith: result.cleanedWith,
    cleanedAt
  })
  return result
}
