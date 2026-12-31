import { AppSettings, getActiveVocabulary, type ProviderId } from './settingsManager'
import { getEffectiveSettings } from './secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure, type WhisperioError } from './errorHandler'
import { noteTranscriptionActivity } from './dictation/watchdog'
import { isLocalHost } from './llm/provider'
import { expandSnippets } from './snippets'
import { ensureManagedServerForUrl } from './localServer'
import { recordSTT, estimateAudioSeconds } from './usageTracker'
import { resolveProviderAudio, LOCAL_MODEL_NEEDS_WAV_MESSAGE, type AudioPayload } from './audioFormat'
import type { DictationContext } from './context'
import { parakeetTranscribe, parakeetAllowed } from './stt/parakeet'
import { isParakeetModelReady } from './stt/parakeetModel'
import { groqTranscribe } from './llm/groq'
import { deepgramTranscribe } from './llm/deepgram'
import { assemblyAITranscribe } from './llm/assembly'
import { mistralTranscribe } from './llm/mistral'
import { isDev, STT_TIMEOUT_MS } from './stt/common'
import { DEFAULT_OPENAI_BASE, whisperTranscribe } from './stt/openai'
import { applyCleanup } from './cleanup'
import { elevenLabsTranscribe } from './stt/elevenlabs'
import { replicateTranscribe } from './stt/replicate'

export { NotConfiguredError, CLEANUP_TIMEOUT_MS, __resetCleanupCandidatesCacheForTests, buildCleanupCandidates, cleanupOnDemand, handleRecordingsCleanup, rewriteClipboardForCommand } from './cleanup'
export type { OnDemandCleanupRequest, OnDemandCleanupResult } from './cleanup'
export { getConfiguredDiarizingProvider, transcribeConversation } from './stt/conversation'
export type { DiarizedResult } from './stt/common'

const DEFAULT_PROMPT = ''

const DEFAULT_MODEL = 'gpt-4o-transcribe'

const SELFHOSTED_MODEL = 'whisper-1'

// STT+ (v1.5): Replicate-hosted STT. `openai/whisper` is Replicate's official
// model (see https://replicate.com/openai/whisper) — verified stable input
// (`audio`, `transcription: "plain text"`) and output (`transcription: string`)
// shape via its docs. Used only when the user hasn't set `sttReplicateModel`.
const DEFAULT_REPLICATE_MODEL = 'openai/whisper'

/** Re-transcribing blocks nothing, and a model on the user's own computer may need minutes. */
export const PATIENT_TIMEOUT_MS = 15 * 60_000

const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  selfhosted: 'Local Model',
  replicate: 'Replicate',
  groq: 'Groq',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
  mistral: 'Mistral',
  parakeet: 'On-device (Parakeet)'
}

export async function transcribeAudio(
  audioBuffer: Buffer,
  filename: string,
  // Context-aware tone (v1.5 Work Item B): the caller (main/index.ts)
  // captures this — live, via context.ts's getActiveContext() — for the
  // normal dictation flow's `dictation:transcribe` handler, or reuses a
  // recording's ORIGINALLY-captured context for reprocessRecording(). This
  // module never calls getActiveContext() itself, or an old recording would
  // get the tone of whatever is in the foreground right now.
  context: DictationContext | null = null,
  // Optional WAV rendition of the same audio (live dictation only; the
  // renderer makes it when `selfhosted` is in the chain). whisper.cpp gets
  // this; every other provider gets `audioBuffer` (WebM/Opus) untouched.
  wavAudio: AudioPayload | null = null,
  // Only the live dictation flow has a hotkey watchdog to feed; Reprocess and
  // other callers must not extend it.
  options: { fromDictation?: boolean } = {}
): Promise<string> {
  const settings = getEffectiveSettings()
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
  // EXPERIMENTAL: with the flag off 'parakeet' is ignored entirely (a stale
  // chain entry must never run, nor become the only provider).
  if (!parakeetAllowed(settings)) {
    chain = chain.filter((p) => p !== 'parakeet')
    if (chain.length === 0) chain = ['openai']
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
      text = await transcribeWithProvider(settings, provider, audio.buffer, audio.filename, noteActivity, options.fromDictation !== true)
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
        isLocal: provider === 'selfhosted' || provider === 'parakeet'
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
  let finalText: string
  try {
    finalText = await applyCleanup(settings, text, context)
  } catch (err) {
    console.warn('[Whisperio] Cleanup failed, using raw transcript:', err instanceof Error ? err.message : String(err))
    finalText = text
  }
  // Snippets run last, on the FINAL transcript (post-cleanup), so a trigger
  // still matches even when cleanup added capitalisation/punctuation. Pure and
  // offline; a no-op when the list is empty.
  return expandSnippets(finalText, settings.snippets)
}

/** Whether any provider in the chain has what it needs. True when unsure: transcribing then explains what is wrong. */
export function canTranscribe(): boolean {
  try {
    const settings = getEffectiveSettings()
    const chain = settings.providerChain?.length ? settings.providerChain : [settings.sttProvider || 'openai', ...(settings.fallbackEnabled ? ['openai', 'elevenlabs'] : [])]
    return chain.some((id) => isProviderConfigured(settings, id as ProviderId))
  } catch {
    return true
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
  // EXPERIMENTAL: hidden/unconfigured unless the flag is on AND the model files exist.
  if (provider === 'parakeet') return parakeetAllowed(settings) && isParakeetModelReady()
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
  onActivity?: () => void,
  patient = false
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

  if (provider === 'parakeet') {
    if (!parakeetAllowed(settings)) {
      throw new Error('On-device Parakeet is experimental and disabled. Enable it in Settings > Experimental.')
    }
    // Any runtime/model error propagates as a provider error so the chain falls through.
    return parakeetTranscribe(audioBuffer, { language: settings.transcriptionLanguage })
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
    return whisperTranscribe(sttApiKey, audioBuffer, filename, prompt, endpoint, model, true, lang, patient ? PATIENT_TIMEOUT_MS : STT_TIMEOUT_MS)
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

  const baseUrl = DEFAULT_OPENAI_BASE
  const model = DEFAULT_MODEL

  const prompt = buildVocabPrompt(settings)

  const lang = settings.transcriptionLanguage?.trim() || 'auto'
  // AI cleanup (settings.cleanupEnabled/cleanupMode) is applied uniformly to
  // whichever STT provider produced the transcript — see applyCleanup() in
  // transcribeAudio(), not per-provider here.
  return whisperTranscribe(apiKey, audioBuffer, filename, prompt, baseUrl, model, false, lang)
}
