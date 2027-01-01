import { net, app } from 'electron'
import { AppSettings, getActiveVocabulary, type ProviderId, type CleanupMode } from './settingsManager'
// Provider API keys are read through this accessor rather than
// settingsManager.loadSettings() directly — it composes settings.json with
// the encrypted key store (secure/keyStore.ts), key store taking precedence
// when OS secure storage is available. See secure/keyAccessor.ts.
import { getEffectiveSettings } from './secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure, type WhisperioError } from './errorHandler'
import { noteTranscriptionActivity } from './dictation/watchdog'
import { guardRedirects, GUARDED_REDIRECT } from './llm/redirectGuard'
import { OpenAICompatibleProvider, AnthropicProvider, ReplicateProvider, selectProvider, isLocalHost, type LLMProvider } from './llm/provider'
import { cleanupTranscription, cleanupTranscriptionDetailed, formatTranscription, rewriteSelection, type CleanupResult } from './postprocess'
import { getServerStatus, ensureManagedServerForUrl } from './localServer'
import { recordSTT, estimateAudioSeconds } from './usageTracker'
import { resolveProviderAudio, LOCAL_MODEL_NEEDS_WAV_MESSAGE, type AudioPayload } from './audioFormat'
import { getRecording, updateRecording } from './recordingStore'
// Context-aware tone (v1.5 Work Item B). resolveToneProfile is the only
// piece of context.ts's logic this file needs — the actual `active-win` call
// (getActiveContext()) is made by the CALLER (main/index.ts), at the moment
// a recording is made or a live dictation is transcribed, and handed in here
// as a plain DictationContext. This module never calls getActiveContext()
// itself, which keeps reprocessRecording() (index.ts) correct: reprocessing
// an OLD recording reuses that recording's ORIGINALLY-captured context,
// never a live snapshot of whatever's in the foreground right now.
import { resolveToneProfile, type DictationContext } from './context'
import { TONE_PROFILE_DESCRIPTIONS } from './llm/prompts'
// Cloud STT+ (v1.6): Groq/Deepgram/AssemblyAI/Mistral BYO-key clients — mirrors
// the mobile app's provider chain (see each file's doc comment for the source
// Swift provider it was ported from). Each is a standalone client function
// following the same shape as whisperTranscribe/elevenLabsTranscribe/
// replicateTranscribe below, not the llm/provider.ts LLMProvider interface
// (that abstraction is for text completion, not speech-to-text).
import { groqTranscribe } from './llm/groq'
import { deepgramTranscribe, deepgramTranscribeDiarized } from './llm/deepgram'
import { assemblyAITranscribe, assemblyAITranscribeDiarized } from './llm/assembly'
import { mistralTranscribe } from './llm/mistral'
import { audioMimeFromFilename } from './llm/audioMime'
// Conversation mode (group/multi-speaker transcription) — ported from
// mobile/WhisperioKit/Sources/WhisperioKit/Conversation.swift. Pure segment
// logic lives in dictation/conversation.ts; this file only picks the
// diarizing provider and shapes its raw words/utterances into segments.
import { buildSpeakerSegments, openAISegments, type SpeakerSegment, type DiarizedWord, type OpenAIDiarizedSegment } from './dictation/conversation'

// True only in unpackaged (development) builds. Used to gate logging of
// privacy-sensitive transcript content so it never reaches production stdout.
// Guarded so it degrades to `false` (no logging) if `app` is unavailable.
import { CLAUDE_TEXT_MODEL } from '../shared/claudeModels'
import { isModelMissing, isOpenAiItself, OPENAI_SPEAKERS, OPENAI_STT_MODEL, OPENAI_STT_OLD, OPENAI_TEXT_MODEL } from '../shared/openaiModels'

function isDev(): boolean {
  try {
    return !app.isPackaged
  } catch {
    return false
  }
}

// SECURITY: every multipart/form-data body in this file is hand-built (see
// each *Transcribe() function below) rather than going through a
// library that quotes/escapes field values — so every value interpolated
// into a `Content-Disposition` header or a form field (filename, prompt,
// language, vocabulary/keyterms, ...) MUST go through this first. `filename`
// in particular arrives from the renderer over the `dictation:transcribe` IPC
// handler (main/index.ts) with no prior validation, so a `"` or a bare CR/LF
// there could otherwise break out of `filename="..."` and inject extra
// headers or multipart parts into the outbound request. Strips CR/LF
// entirely (there is no legitimate reason a filename/prompt/vocab term needs
// a raw newline) and escapes `"` per the standard multipart quoted-string
// convention.
function sanitizeMultipartField(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"')
}

const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1'
const ELEVENLABS_STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text'
const DEFAULT_PROMPT = ''
const SELFHOSTED_MODEL = 'whisper-1'

// STT+ (v1.5): Replicate-hosted STT. `openai/whisper` is Replicate's official
// model (see https://replicate.com/openai/whisper) — verified stable input
// (`audio`, `transcription: "plain text"`) and output (`transcription: string`)
// shape via its docs. Used only when the user hasn't set `sttReplicateModel`.
const DEFAULT_REPLICATE_MODEL = 'openai/whisper'
const REPLICATE_API_BASE = 'https://api.replicate.com/v1'
// Prefer: wait caps at 60s server-side (Replicate HTTP API docs); a dictation
// clip is short, so this is generous headroom for the client-side abort.
const REPLICATE_TIMEOUT_MS = 55_000

// Upper bound for automatic transcript cleanup; after this the raw text is used.
export const CLEANUP_TIMEOUT_MS = 20_000

const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  selfhosted: 'Local Model',
  replicate: 'Replicate',
  groq: 'Groq',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
  mistral: 'Mistral'
}

interface TranscribeResult {
  text: string
}

// Default models used when the user leaves `aiModel` blank — one sensible
// choice per provider flavor rather than a single global default, since
// OpenAI/Anthropic/local-server model namespaces don't overlap.
/** For a server with OpenAI's interface at the user's own address. OpenAI itself gets OPENAI_TEXT_MODEL. */
const DEFAULT_COMPATIBLE_CLEANUP_MODEL = 'gpt-4o-mini'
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

  if (settings.openaiApiKey || settings.aiProvider === 'openai') {
    pushCandidate(candidates, () =>
      new OpenAICompatibleProvider({
        id: 'openai',
        // The address belongs to the chosen provider. With another one, the OpenAI key must not go there.
        baseUrl: (!settings.aiProvider || settings.aiProvider === 'openai' ? baseUrl : '') || 'https://api.openai.com',
        apiKey: settings.openaiApiKey || undefined,
        model: model || (isOpenAiItself(!settings.aiProvider || settings.aiProvider === 'openai' ? baseUrl : '') ? OPENAI_TEXT_MODEL : DEFAULT_COMPATIBLE_CLEANUP_MODEL)
      })
    )
  }

  if (settings.anthropicApiKey) {
    pushCandidate(candidates, () =>
      new AnthropicProvider({
        id: 'anthropic',
        apiKey: settings.anthropicApiKey,
        model: model || CLAUDE_TEXT_MODEL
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
async function applyCleanup(settings: AppSettings, raw: string, context: DictationContext | null): Promise<string> {
  if (!settings.cleanupAuto || settings.cleanupMode === 'off') {
    return raw
  }

  activeCleanupAbort?.abort()
  const controller = new AbortController()
  activeCleanupAbort = controller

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
  spokenCommand: string
): Promise<CleanupResult> {
  const settings = getEffectiveSettings()
  const provider = await selectProvider(settings, buildCleanupCandidates(settings))
  if (!provider) {
    throw new NotConfiguredError(
      'No AI provider is set up for command-mode rewriting. Add an OpenAI, Anthropic, or Replicate API key, ' +
        'or a local model, in Settings.'
    )
  }
  return rewriteSelection(clipboardText, { command: spokenCommand, provider })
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
  context: DictationContext | null = null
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

  const provider = await selectProvider(settings, buildCleanupCandidates(settings))

  if (instruction !== null) {
    const result = await formatTranscription(raw, { instruction, provider })
    return { ...result, cleanedWith }
  }

  const vocab = getActiveVocabulary(settings)
  const result = await cleanupTranscriptionDetailed(raw, {
    cleanupMode: mode as CleanupMode,
    vocab,
    tone: resolveToneDescription(settings, context),
    provider
  })
  return { ...result, cleanedWith }
}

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
  const result = await cleanupOnDemand(rec.transcription, options, context)
  await updateRecording(id, {
    cleanedText: result.ok ? result.text : undefined,
    cleanedWith: result.cleanedWith
  })
  return result
}

export async function transcribeAudio(
  audioBuffer: Buffer,
  filename: string,
  // Context-aware tone (v1.5 Work Item B): the caller (main/index.ts)
  // captures this — live, via context.ts's getActiveContext() — for the
  // normal dictation flow's `dictation:transcribe` handler, or reuses a
  // recording's ORIGINALLY-captured context for reprocessRecording(). This
  // module never calls getActiveContext() itself; see the import comment
  // above for why that split matters for reprocessing correctness.
  context: DictationContext | null = null,
  // Optional WAV rendition of the same audio (live dictation only; the
  // renderer makes it when `selfhosted` is in the chain). whisper.cpp gets
  // this; every other provider gets `audioBuffer` (WebM/Opus) untouched.
  wavAudio: AudioPayload | null = null,
  // Only the live dictation flow has a hotkey watchdog to feed; Reprocess and
  // other callers must not extend it.
  options: { fromDictation?: boolean } = {}
): Promise<string> {
  let settings: AppSettings
  try {
    settings = getEffectiveSettings()
  } catch (err) {
    notifyTranscriptionFailure([recordTranscriptionError(err as Error, 'settings')])
    throw err
  }
  const noteActivity = options.fromDictation ? noteTranscriptionActivity : undefined

  // Build effective chain: use providerChain if set, otherwise legacy sttProvider + fallback
  let chain: ProviderId[]
  if (settings.providerChain && settings.providerChain.length > 0) {
    chain = settings.providerChain
  } else {
    chain = [settings.sttProvider || 'openai']
    if (settings.fallbackEnabled) {
      const fallback: ProviderId = settings.sttProvider === 'openai' ? 'elevenlabs' : 'openai'
      chain.push(fallback)
    }
  }

  // Filter to only configured providers, but keep at least the first one to get a proper error
  const configuredChain = chain.filter((p) => isProviderConfigured(settings, p))
  if (configuredChain.length === 0) {
    // Try the first provider anyway — it will throw a descriptive error
    configuredChain.push(chain[0])
  }

  // Providers only RECORD their errors and throw (they fire from native
  // callbacks, so they must not decide about toasts). The catch below runs
  // after an await, in this function's own scope: it collects each failure and
  // ONE notification is shown only if the whole chain failed.
  const failures: WhisperioError[] = []
  let firstError: Error | null = null
  let text: string | null = null
  for (let i = 0; i < configuredChain.length; i++) {
    const provider = configuredChain[i]
    noteActivity?.()
    const audio = resolveProviderAudio(provider, { buffer: audioBuffer, filename }, wavAudio)
    if (!audio) {
      // selfhosted but we only hold WebM (e.g. Reprocess): skip, fall through.
      if (!firstError) firstError = new Error(LOCAL_MODEL_NEEDS_WAV_MESSAGE)
      continue
    }
    try {
      text = await transcribeWithProvider(settings, provider, audio.buffer, audio.filename, noteActivity)
      // PACZKA METERING (v1.6): report usage after every successful STT call,
      // including local/self-hosted (isLocal forces cost to 0 there, but the
      // request/audio-seconds counters still stay complete). recordSTT()
      // never throws, so this can't turn a metering hiccup into a broken
      // transcription.
      recordSTT({
        provider,
        // Exact duration from the WAV when we have one (as before this
        // change), else the WebM byte-rate estimate.
        audioSeconds: wavAudio
          ? estimateAudioSeconds(wavAudio.buffer, wavAudio.filename)
          : estimateAudioSeconds(audio.buffer, audio.filename),
        ...(provider === 'openai' ? { model: openAiSttUsed } : {}),
        isLocal: provider === 'selfhosted'
      })
      if (firstError) {
        // Not a toast, but a broken primary must not be completely silent.
        console.warn(
          `[Whisperio] ${PROVIDER_LABELS[configuredChain[0]]} failed (${firstError.message}); ${PROVIDER_LABELS[provider]} succeeded.`
        )
      }
      break
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      if (!firstError) firstError = e
      failures.push(describeTranscriptionError(e, provider))
    }
  }

  if (text === null) {
    const finalError = firstError || new Error('No providers configured. Open Settings to set up a provider.')
    notifyTranscriptionFailure(failures.length ? failures : [describeTranscriptionError(finalError, configuredChain[0] ?? 'unknown')])
    throw finalError
  }

  // Cleanup runs AFTER the STT chain and is fail-soft: a cleanup problem must
  // never discard a good transcript or re-bill the next STT provider.
  noteActivity?.() // cleanup starting
  try {
    return await applyCleanup(settings, text, context)
  } catch (err) {
    console.warn('[Whisperio] Cleanup failed, using raw transcript:', err instanceof Error ? err.message : String(err))
    return text
  }
}

function isProviderConfigured(settings: AppSettings, provider: ProviderId): boolean {
  // 'openai' means api.openai.com, full stop: the openai branch of
  // transcribeWithProvider() hardcodes DEFAULT_OPENAI_BASE and never reads
  // settings.openaiBaseUrl -- that setting belongs to the 'selfhosted'
  // provider below. Counting a bare base URL as "configured" here kept a
  // keyless openai in the fallback chain, so the chain burned its first hop
  // on a provider guaranteed to throw 'No OpenAI API key configured' instead
  // of going straight to the next configured provider. The api key is the
  // only thing this branch actually needs.
  if (provider === 'openai') return !!settings.openaiApiKey
  if (provider === 'elevenlabs') return !!settings.elevenlabsApiKey
  if (provider === 'selfhosted') return !!settings.openaiBaseUrl?.trim()
  if (provider === 'replicate') return !!settings.replicateApiKey
  if (provider === 'groq') return !!settings.groqApiKey
  if (provider === 'deepgram') return !!settings.deepgramApiKey
  if (provider === 'assemblyai') return !!settings.assemblyaiApiKey
  if (provider === 'mistral') return !!settings.mistralApiKey
  return false
}

/**
 * The `prompt` every prompt-accepting STT provider (openai, selfhosted,
 * replicate, groq, mistral) sends: the user's transcription prompt with the
 * active custom vocabulary appended as an exact-spelling hint. Keeping this in
 * one place means the wording — which providers bias their decoding on — can't
 * drift between backends. ElevenLabs/Deepgram/AssemblyAI don't take a prompt;
 * they get the raw vocabulary as keyterms instead (see elevenLabsTranscribe).
 */
function buildVocabPrompt(settings: AppSettings): string {
  const basePrompt = settings.transcriptionPrompt || DEFAULT_PROMPT
  const vocab = getActiveVocabulary(settings)
  return vocab
    ? `${basePrompt}\n\nTechnical terms that may appear (use these exact spellings): ${vocab}`
    : basePrompt
}

async function transcribeWithProvider(
  settings: AppSettings,
  provider: ProviderId,
  audioBuffer: Buffer,
  filename: string,
  onActivity?: () => void
): Promise<string> {
  if (provider === 'elevenlabs') {
    const apiKey = settings.elevenlabsApiKey
    if (!apiKey) {
      const err = new Error('No ElevenLabs API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'elevenlabs')
      throw err
    }
    const vocab = getActiveVocabulary(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return elevenLabsTranscribe(apiKey, audioBuffer, filename, vocab, lang)
  }

  if (provider === 'selfhosted') {
    const baseUrl = settings.openaiBaseUrl?.trim()
    if (!baseUrl) {
      const err = new Error('No self-hosted server URL configured. Open Settings to set it.')
      recordTranscriptionError(err, 'selfhosted')
      throw err
    }
    // CONNECTION SECURITY: only allow http:// for loopback/private hosts (the
    // isLocalHost helper shared with llm/provider.ts) — a public host must use
    // https://, or the request is rejected before it ever leaves the machine.
    let parsedUrl: URL
    try {
      parsedUrl = new URL(baseUrl)
    } catch {
      const err = new Error(`Self-hosted server URL is invalid: "${baseUrl}". Open Settings to fix it.`)
      recordTranscriptionError(err, 'selfhosted')
      throw err
    }
    if (parsedUrl.protocol !== 'https:' && !isLocalHost(parsedUrl.hostname)) {
      const err = new Error(
        `Self-hosted server URL must use https:// for a public host (got ${parsedUrl.protocol}//${parsedUrl.hostname}). ` +
          'http:// is only allowed for loopback/private addresses. Open Settings to fix it.'
      )
      recordTranscriptionError(err, 'selfhosted')
      throw err
    }
    const model = settings.whisperModel?.trim() || SELFHOSTED_MODEL
    const prompt = buildVocabPrompt(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    // whisper.cpp uses /inference, OpenAI-compatible servers use /v1/audio/transcriptions
    const endpoint = baseUrl.includes('/v1') ? `${baseUrl}/audio/transcriptions` : `${baseUrl}/inference`
    // Bearer token for a private/self-hosted server that requires auth — empty
    // (the default) preserves today's no-Authorization-header behavior.
    const sttApiKey = settings.sttApiKey?.trim() || ''
    // The managed local server is stopped after idle (and not started at app
    // launch): (re)start it on demand so this request does not hit a refused
    // connection. Best-effort: a failed ensure must not block the request (the
    // user's own server may be up); if the request fails the chain falls
    // through as usual.
    try {
      await ensureManagedServerForUrl(baseUrl, model)
    } catch (err) {
      if (isDev()) console.warn('[Whisperio] Could not ensure local whisper server:', err)
    }
    return whisperTranscribe(sttApiKey, audioBuffer, filename, prompt, endpoint, model, true, lang)
  }

  if (provider === 'replicate') {
    const apiKey = settings.replicateApiKey
    if (!apiKey) {
      const err = new Error('No Replicate API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'replicate')
      throw err
    }
    const model = settings.sttReplicateModel?.trim() || DEFAULT_REPLICATE_MODEL
    const prompt = buildVocabPrompt(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return replicateTranscribe(apiKey, model, audioBuffer, prompt, lang)
  }

  if (provider === 'groq') {
    const apiKey = settings.groqApiKey
    if (!apiKey) {
      const err = new Error('No Groq API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'groq')
      throw err
    }
    const model = settings.sttGroqModel?.trim() || ''
    const prompt = buildVocabPrompt(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return groqTranscribe(apiKey, audioBuffer, filename, prompt, model, lang)
  }

  if (provider === 'deepgram') {
    const apiKey = settings.deepgramApiKey
    if (!apiKey) {
      const err = new Error('No Deepgram API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'deepgram')
      throw err
    }
    const model = settings.sttDeepgramModel?.trim() || ''
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return deepgramTranscribe(apiKey, audioBuffer, model, lang)
  }

  if (provider === 'assemblyai') {
    const apiKey = settings.assemblyaiApiKey
    if (!apiKey) {
      const err = new Error('No AssemblyAI API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'assemblyai')
      throw err
    }
    const model = settings.sttAssemblyaiModel?.trim() || ''
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return assemblyAITranscribe(apiKey, audioBuffer, model, lang, onActivity)
  }

  if (provider === 'mistral') {
    const apiKey = settings.mistralApiKey
    if (!apiKey) {
      const err = new Error('No Mistral API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'mistral')
      throw err
    }
    const model = settings.sttMistralModel?.trim() || ''
    const prompt = buildVocabPrompt(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return mistralTranscribe(apiKey, audioBuffer, filename, prompt, model, lang)
  }

  // openai
  const apiKey = settings.openaiApiKey
  if (!apiKey) {
    const err = new Error('No OpenAI API key configured. Open Settings to set it.')
    recordTranscriptionError(err, 'openai')
    throw err
  }

  const prompt = buildVocabPrompt(settings)

  const lang = settings.transcriptionLanguage?.trim() || 'auto'
  // AI cleanup (settings.cleanupEnabled/cleanupMode) is applied uniformly to
  // whichever STT provider produced the transcript — see applyCleanup() in
  // transcribeAudio(), not per-provider here.
  return openAiTranscribe(apiKey, audioBuffer, filename, prompt, lang, onActivity)
}

/** OpenAI did not take the request as it was. `missing` = because of the model. */
class OpenAiRefusal extends Error {
  constructor(message: string, readonly missing: boolean) {
    super(message)
  }
}

/** What the last transcription by OpenAI was made with, for the cost. */
let openAiSttUsed = OPENAI_STT_MODEL
/** The key for which the new model does not exist, so that not every dictation is sent twice. Until the next start. */
let keyWithoutNewModel: string | null = null

/** With the new model; once more with the old one when OpenAI refuses, as long as the old one exists. */
async function openAiTranscribe(apiKey: string, audio: Buffer, filename: string, prompt: string, language: string, onActivity?: () => void): Promise<string> {
  const models = [OPENAI_STT_MODEL]
  if (Date.now() < OPENAI_STT_OLD.until) models.push(OPENAI_STT_OLD.model)
  if (models.length > 1 && keyWithoutNewModel === apiKey) models.reverse()
  let first: unknown
  for (const model of models) {
    try {
      onActivity?.()
      const text = await whisperTranscribe(apiKey, audio, filename, prompt, DEFAULT_OPENAI_BASE, model, false, language)
      openAiSttUsed = model
      if (model === OPENAI_STT_MODEL) keyWithoutNewModel = null
      else if (first instanceof OpenAiRefusal && first.missing) keyWithoutNewModel = apiKey
      return text
    } catch (err) {
      first ??= err
      if (!(err instanceof OpenAiRefusal)) break
    }
  }
  throw first
}

function whisperTranscribe(apiKey: string, audioBuffer: Buffer, filename: string, prompt: string, baseUrl: string, model: string, directUrl = false, language = 'auto'): Promise<string> {
  const errProvider = directUrl ? 'selfhosted' : 'openai'
  const errLabel = directUrl ? 'Self-hosted' : 'OpenAI'
  const boundary = `----Whisperio${Date.now()}`

  const parts: Buffer[] = []
  const safeFilename = sanitizeMultipartField(filename)
  const safeModel = sanitizeMultipartField(model)
  const safePrompt = sanitizeMultipartField(prompt)
  const safeLanguage = sanitizeMultipartField(language)

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${audioMimeFromFilename(filename, audioBuffer)}\r\n\r\n`
  ))
  parts.push(audioBuffer)
  parts.push(Buffer.from('\r\n'))

  if (!directUrl) {
    // OpenAI format — send model and prompt
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${safeModel}\r\n`
    ))
    if (prompt) {
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${safePrompt}\r\n`
      ))
    }
  }

  // response_format for whisper.cpp
  if (directUrl) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n`
    ))
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="temperature"\r\n\r\n0\r\n`
    ))
  }

  if (language && language !== 'auto') {
    // The new model takes a list, and not both fields at once.
    const field = !directUrl && model === OPENAI_STT_MODEL ? 'languages[]' : 'language'
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<string>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error(`${errLabel} transcription request timed out after 45s`)
        recordTranscriptionError(err, errProvider)
        reject(err)
      }
    }, 45_000)

    const settle = <T>(fn: (val: T) => void) => (val: T) => {
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        fn(val)
      }
    }

    const targetUrl = directUrl ? baseUrl : `${baseUrl}/audio/transcriptions`
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    if (apiKey) {
      request.setHeader('Authorization', `Bearer ${apiKey}`)
    }
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        // Don't log transcript/response bodies in production — this is a privacy
        // app and main-process stdout is commonly captured by run/crash tooling.
        if (isDev()) {
          console.log(`[Whisperio] Transcription response (${response.statusCode}): ${responseBody.substring(0, 200)}`)
        }
        if (response.statusCode !== 200) {
          // Keep the raw provider body out of the user-facing Error message.
          if (isDev()) console.error(`[Whisperio] OpenAI API error body: ${responseBody}`)
          const message = `${errLabel} API error ${response.statusCode}`
          const missing = isModelMissing(response.statusCode, responseBody)
          const err = !directUrl && (missing || response.statusCode === 400) ? new OpenAiRefusal(message, missing) : new Error(message)
          recordTranscriptionError(err, errProvider)
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as TranscribeResult
          // A 200 whose JSON carries no `text` is a provider-side failure, not
          // an empty dictation: resolving it would report success, record STT
          // usage, skip the rest of the provider chain, and hand the caller
          // `undefined` as the transcript. Reject so the fallback chain in
          // transcribeAudio() actually gets a turn.
          if (typeof data.text !== 'string') {
            const err = new Error(
              `${errLabel} transcription response contained no text (HTTP ${response.statusCode})`
            )
            recordTranscriptionError(err, errProvider)
            settle(reject)(err)
            return
          }
          if (isDev()) console.log(`[Whisperio] Transcribed text: "${data.text.substring(0, 100)}"`)
          settle(resolve)(data.text)
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, errProvider)
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, errProvider)
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, errProvider)
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, errProvider)
      settle(reject)(err)
    })
    request.write(body)
    request.end()
  })
}

function elevenLabsTranscribe(apiKey: string, audioBuffer: Buffer, filename: string, vocabulary: string, language: string): Promise<string> {
  const boundary = `----Whisperio${Date.now()}`
  const parts: Buffer[] = []
  const safeFilename = sanitizeMultipartField(filename)
  const safeLanguage = sanitizeMultipartField(language)

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${audioMimeFromFilename(filename, audioBuffer)}\r\n\r\n`
  ))
  parts.push(audioBuffer)
  parts.push(Buffer.from('\r\n'))

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v2\r\n`
  ))

  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language_code"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  if (vocabulary) {
    const keyterms = vocabulary.split(',').map((t) => t.trim()).filter(Boolean)
    for (const term of keyterms) {
      const safeTerm = sanitizeMultipartField(term)
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="keyterms"\r\n\r\n${safeTerm}\r\n`
      ))
    }
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<string>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error('ElevenLabs transcription request timed out after 45s')
        recordTranscriptionError(err, 'elevenlabs')
        reject(err)
      }
    }, 45_000)

    const settle = <T>(fn: (val: T) => void) => (val: T) => {
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        fn(val)
      }
    }

    const targetUrl = ELEVENLABS_STT_URL
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    request.setHeader('xi-api-key', apiKey)
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        if (response.statusCode !== 200) {
          if (isDev()) console.error(`[Whisperio] ElevenLabs API error body: ${responseBody}`)
          const err = new Error(`ElevenLabs API error ${response.statusCode}`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as TranscribeResult
          // See whisperTranscribe above: a 200 with no `text` must fail, not
          // resolve `undefined` as a successful (empty) transcript.
          if (typeof data.text !== 'string') {
            const err = new Error(
              `ElevenLabs transcription response contained no text (HTTP ${response.statusCode})`
            )
            recordTranscriptionError(err, 'elevenlabs')
            settle(reject)(err)
            return
          }
          settle(resolve)(data.text)
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'elevenlabs')
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
  })
}

interface ElevenLabsWord {
  text: string
  start?: number
  end?: number
  type?: string
  speaker_id?: string
}

interface ElevenLabsDiarizedResponse {
  text: string
  words?: ElevenLabsWord[]
}

export interface DiarizedResult {
  segments: SpeakerSegment[]
  text: string
}

/**
 * Conversation mode's ElevenLabs call: same endpoint as elevenLabsTranscribe
 * with `diarize=true` (Scribe v2 — diarization needs v2), folding the
 * returned word stream into per-speaker segments via
 * dictation/conversation.ts's buildSpeakerSegments(). Mirrors
 * ElevenLabsProvider.swift's transcribeDiarized().
 */
function elevenLabsTranscribeDiarized(
  apiKey: string,
  audioBuffer: Buffer,
  filename: string,
  vocabulary: string,
  language: string
): Promise<DiarizedResult> {
  const boundary = `----Whisperio${Date.now()}`
  const parts: Buffer[] = []
  const safeFilename = sanitizeMultipartField(filename)
  const safeLanguage = sanitizeMultipartField(language)

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${audioMimeFromFilename(filename, audioBuffer)}\r\n\r\n`
  ))
  parts.push(audioBuffer)
  parts.push(Buffer.from('\r\n'))

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v2\r\n`
  ))
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="diarize"\r\n\r\ntrue\r\n`
  ))

  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language_code"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  if (vocabulary) {
    const keyterms = vocabulary.split(',').map((t) => t.trim()).filter(Boolean)
    for (const term of keyterms) {
      const safeTerm = sanitizeMultipartField(term)
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="keyterms"\r\n\r\n${safeTerm}\r\n`
      ))
    }
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<DiarizedResult>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error('ElevenLabs transcription request timed out after 45s')
        recordTranscriptionError(err, 'elevenlabs')
        reject(err)
      }
    }, 45_000)

    const settle = <T>(fn: (val: T) => void) => (val: T) => {
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        fn(val)
      }
    }

    const targetUrl = ELEVENLABS_STT_URL
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    request.setHeader('xi-api-key', apiKey)
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        if (response.statusCode !== 200) {
          if (isDev()) console.error(`[Whisperio] ElevenLabs API error body: ${responseBody}`)
          const err = new Error(`ElevenLabs API error ${response.statusCode}`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as ElevenLabsDiarizedResponse
          const words: DiarizedWord[] = (data.words ?? []).map((w) => ({
            text: w.text,
            start: w.start,
            end: w.end,
            type: w.type ?? 'word',
            speakerId: w.speaker_id
          }))
          const segments = buildSpeakerSegments(words)
          const text = segments.length > 0 ? segments.map((s) => s.text).join(' ') : data.text ?? ''
          settle(resolve)({ segments, text })
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'elevenlabs')
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
  })
}

const NO_SPEAKERS_MESSAGE =
  'OpenAI has no model for this key that can tell speakers apart. Turn on ElevenLabs, Deepgram or AssemblyAI in Settings, Providers, and turn OpenAI off or move it below.'

interface OpenAIDiarizedResponse {
  text?: string
  segments?: OpenAIDiarizedSegment[]
}

/**
 * Conversation mode's OpenAI call: reuses the same multipart/net.request
 * plumbing as whisperTranscribe() (transcribeAudio()'s OpenAI path) rather
 * than duplicating the request builder, but targets
 * `gpt-4o-transcribe-diarize` with `response_format=diarized_json` — OpenAI's
 * "up to 4 speakers" group-transcription model — and maps the returned
 * per-segment `speaker` labels ("A"/"B"/…) into SpeakerSegments via
 * dictation/conversation.ts's openAISegments().
 */
function openAITranscribeDiarized(
  apiKey: string,
  audioBuffer: Buffer,
  filename: string,
  language: string
): Promise<DiarizedResult> {
  const boundary = `----Whisperio${Date.now()}`
  const parts: Buffer[] = []
  const safeFilename = sanitizeMultipartField(filename)
  const safeLanguage = sanitizeMultipartField(language)

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${audioMimeFromFilename(filename, audioBuffer)}\r\n\r\n`
  ))
  parts.push(audioBuffer)
  parts.push(Buffer.from('\r\n'))

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${OPENAI_SPEAKERS.model}\r\n`
  ))
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\ndiarized_json\r\n`
  ))
  // Without it OpenAI refuses everything longer than 30 seconds.
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="chunking_strategy"\r\n\r\nauto\r\n`
  ))

  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<DiarizedResult>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error('OpenAI transcription request timed out after 45s')
        recordTranscriptionError(err, 'openai')
        reject(err)
      }
    }, 45_000)

    const settle = <T>(fn: (val: T) => void) => (val: T) => {
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        fn(val)
      }
    }

    const targetUrl = `${DEFAULT_OPENAI_BASE}/audio/transcriptions`
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    request.setHeader('Authorization', `Bearer ${apiKey}`)
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        if (response.statusCode !== 200) {
          if (isDev()) console.error(`[Whisperio] OpenAI API error body: ${responseBody}`)
          const gone = isModelMissing(response.statusCode, responseBody) || (response.statusCode === 400 && Date.now() >= OPENAI_SPEAKERS.until)
          const err = new Error(gone ? NO_SPEAKERS_MESSAGE : `OpenAI API error ${response.statusCode}`)
          recordTranscriptionError(err, 'openai')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as OpenAIDiarizedResponse
          const segments = openAISegments(data.segments ?? [])
          const text = segments.length > 0 ? segments.map((s) => s.text).join(' ') : data.text ?? ''
          settle(resolve)({ segments, text })
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'openai')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'openai')
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, 'openai')
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'openai')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
  })
}

/** These can tell speakers apart. */
const DIARIZING_PROVIDERS: readonly ProviderId[] = ['elevenlabs', 'openai', 'deepgram', 'assemblyai']

/**
 * The provider that gets a conversation: the first one the user turned on that can tell speakers apart and
 * has a key. A stored key alone is not a choice, so a provider that is turned off never gets the audio. Null
 * when there is none; then the record button is off and nothing is sent.
 */
export function getConfiguredDiarizingProvider(settings: AppSettings): ProviderId | null {
  const chosen: ProviderId[] = settings.providerChain?.length ? settings.providerChain : [settings.sttProvider || 'openai']
  if (!settings.providerChain?.length && settings.fallbackEnabled) chosen.push(settings.sttProvider === 'openai' ? 'elevenlabs' : 'openai')
  return chosen.find((p) => DIARIZING_PROVIDERS.includes(p) && isProviderConfigured(settings, p)) ?? null
}

export async function transcribeConversation(
  audioBuffer: Buffer,
  filename: string
): Promise<DiarizedResult> {
  // Capture everything the catch needs BEFORE the try: nothing in the catch
  // may throw and mask the original error / lose the toast.
  let diarizingProvider: string = 'unknown'
  try {
    diarizingProvider = getConfiguredDiarizingProvider(getEffectiveSettings()) ?? 'unknown'
  } catch {
    /* keep 'unknown' */
  }
  try {
    return await transcribeConversationInner(audioBuffer, filename)
  } catch (err) {
    // Providers only record; this single-provider flow has no fallback, so
    // notify here (after an await, in scope).
    const e = err instanceof Error ? err : new Error(String(err))
    notifyTranscriptionFailure([describeTranscriptionError(e, diarizingProvider)])
    throw err
  }
}

async function transcribeConversationInner(
  audioBuffer: Buffer,
  filename: string
): Promise<DiarizedResult> {
  const settings = getEffectiveSettings()
  const provider = getConfiguredDiarizingProvider(settings)

  if (!provider) {
    const err = new Error(
      'No provider that can tell speakers apart is turned on and has a key, so nothing was sent. ' +
        'Turn on ElevenLabs, OpenAI, Deepgram or AssemblyAI in Settings, Providers.'
    )
    recordTranscriptionError(err, 'elevenlabs')
    throw err
  }

  const lang = settings.transcriptionLanguage?.trim() || 'auto'

  if (provider === 'elevenlabs') {
    const vocab = getActiveVocabulary(settings)
    return elevenLabsTranscribeDiarized(settings.elevenlabsApiKey, audioBuffer, filename, vocab, lang)
  }

  if (provider === 'openai') {
    return openAITranscribeDiarized(settings.openaiApiKey, audioBuffer, filename, lang)
  }

  if (provider === 'deepgram') {
    const model = settings.sttDeepgramModel?.trim() || ''
    return deepgramTranscribeDiarized(settings.deepgramApiKey, audioBuffer, model, lang)
  }

  // assemblyai
  const model = settings.sttAssemblyaiModel?.trim() || ''
  return assemblyAITranscribeDiarized(settings.assemblyaiApiKey, audioBuffer, model, lang)
}

interface ReplicatePredictionResponse {
  status?: string
  output?: unknown
  error?: string | null
}

// Different Replicate STT models shape their output differently: the official
// `openai/whisper` model returns a plain string under `output.transcription`
// (when the `transcription` input is "plain text"); several community models
// (e.g. incredibly-fast-whisper) return the raw HF pipeline dict directly as
// `output`, i.e. `{ text: "..." }`. Handle both shapes plus the (unlikely but
// cheap-to-support) case where `output` is already a bare string.
function extractReplicateTranscription(output: unknown): string | null {
  if (typeof output === 'string') return output
  if (output && typeof output === 'object') {
    const obj = output as Record<string, unknown>
    if (typeof obj.transcription === 'string') return obj.transcription
    if (typeof obj.text === 'string') return obj.text
  }
  return null
}

/**
 * STT+ (v1.5): Replicate-hosted Whisper. Uses `fetch` (not electron's `net`,
 * unlike the other STT providers in this file) — Replicate's API is plain
 * JSON, not multipart, so there's no benefit to net.request's streaming body
 * builder, and this keeps the call shape consistent with llm/provider.ts's
 * fetch-based providers for the same reasons (testability, AbortSignal).
 *
 * Audio is sent as a base64 data URI in `input.audio` (dictations are short,
 * comfortably under Replicate's data-URI size guidance) to
 * `POST /v1/models/{model}/predictions` with `Prefer: wait` so the response
 * comes back synchronously when the model finishes in time.
 */
async function replicateTranscribe(
  apiKey: string,
  model: string,
  audioBuffer: Buffer,
  prompt: string,
  language: string
): Promise<string> {
  const dataUri = `data:${audioMimeFromFilename('', audioBuffer)};base64,${audioBuffer.toString('base64')}`
  const input: Record<string, unknown> = {
    audio: dataUri,
    // Forces the official openai/whisper model's output.transcription to be a
    // plain string rather than srt/vtt; harmless extra input on models that
    // don't recognize the field.
    transcription: 'plain text'
  }
  if (language && language !== 'auto') input.language = language
  if (prompt) input.initial_prompt = prompt

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REPLICATE_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(`${REPLICATE_API_BASE}/models/${model}/predictions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Prefer: 'wait'
      },
      body: JSON.stringify({ input }),
      signal: controller.signal,
      redirect: 'error'
    })
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err))
    recordTranscriptionError(error, 'replicate')
    throw error
  } finally {
    clearTimeout(timeout)
  }

  const rawText = await response.text()

  if (!response.ok) {
    if (isDev()) console.error(`[Whisperio] Replicate API error body: ${rawText}`)
    const err = new Error(`Replicate API error ${response.status}`)
    recordTranscriptionError(err, 'replicate')
    throw err
  }

  let body: ReplicatePredictionResponse
  try {
    body = JSON.parse(rawText) as ReplicatePredictionResponse
  } catch {
    const err = new Error(`Failed to parse Replicate response (HTTP ${response.status})`)
    recordTranscriptionError(err, 'replicate')
    throw err
  }

  // Prefer: wait returns a non-terminal status ("starting"/"processing") if
  // the model didn't finish within the wait window, or "failed"/"canceled" on
  // a model-side error — either way there's no usable output yet.
  if (body.status && body.status !== 'succeeded') {
    const err = new Error(`Replicate prediction did not complete in time (status: ${body.status})`)
    recordTranscriptionError(err, 'replicate')
    throw err
  }

  const text = extractReplicateTranscription(body.output)
  if (text === null) {
    const err = new Error('Replicate response did not contain a transcription')
    recordTranscriptionError(err, 'replicate')
    throw err
  }
  return text
}

