import { AppSettings, getActiveVocabulary, type ProviderId } from './settingsManager'
import { getEffectiveSettings } from './secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure, type KeptWhere, type WhisperioError } from './errorHandler'
import { noteTranscriptionActivity } from './dictation/watchdog'
import { isLocalHost } from './llm/provider'
import { expandSnippets } from './snippets'
import { ensureManagedServerForUrl } from './localServer'
import { refuseTooBigFile } from './stt/fileLimits'
import { recordSTT, estimateAudioSeconds } from './usageTracker'
import { nameByContent } from '../shared/soundFile'
import { resolveProviderAudio, LOCAL_MODEL_NEEDS_WAV_MESSAGE, type AudioPayload } from './audioFormat'
import type { DictationContext } from './context'
import { parakeetTranscribe, parakeetAllowed } from './stt/parakeet'
import { groqTranscribe } from './llm/groq'
import { deepgramTranscribe } from './llm/deepgram'
import { assemblyAITranscribe } from './llm/assembly'
import { mistralTranscribe } from './llm/mistral'
import { placeOf } from '../shared/audioTrail'
import { ANY_MODEL, modelFor } from '../shared/serverModel'
import { fullAddress, serverOrigin } from '../shared/serverOrigin'
import { noteAudioWentTo } from './recordingStore'
import { chosenProviders, isProviderConfigured, PROVIDER_LABELS } from './stt/chosen'
import { isDev, PATIENT_TIMEOUT_MS, STT_TIMEOUT_MS } from './stt/common'
import { isCancelled, throwIfCancelled } from './stt/cancel'
import { withOneRetry } from './stt/retry'
import { noteTranscriptionAnswer } from './keyStates'
import { lastOpenAiSttModel, openAiTranscribe, refuseTooBigForOpenAi, whisperTranscribe } from './stt/openai'
import { applyCleanup } from './cleanup'
import { elevenLabsTranscribe } from './stt/elevenlabs'
import { REPLICATE_TIMEOUT_MS, replicateTranscribe } from './stt/replicate'

export { NotConfiguredError, CLEANUP_TIMEOUT_MS, __resetCleanupCandidatesCacheForTests, buildCleanupCandidates, cancelRecordingsCleanup, cleanupOnDemand, handleRecordingsCleanup, rewriteClipboardForCommand } from './cleanup'
export type { OnDemandCleanupRequest, OnDemandCleanupResult } from './cleanup'
export { getConfiguredDiarizingProvider, transcribeConversation } from './stt/conversation'
export type { DiarizedResult } from './stt/common'

const DEFAULT_PROMPT = ''

// STT+ (v1.5): Replicate-hosted STT. `openai/whisper` is Replicate's official
// model (see https://replicate.com/openai/whisper) — verified stable input
// (`audio`, `transcription: "plain text"`) and output (`transcription: string`)
// shape via its docs. Used only when the user hasn't set `sttReplicateModel`.
const DEFAULT_REPLICATE_MODEL = 'openai/whisper'

/** A model on the user's own computer may need longer than the recording. Less than the watchdog allows in all. */
const OWN_SERVER_MAX_MS = 5 * 60_000
/** With another provider behind it: a server that hangs must leave it its time, and nobody waits five minutes for that. */
const OWN_SERVER_MAX_WITH_BACKUP_MS = 2 * 60_000
const ownServerTimeout = (seconds: number, last: boolean): number => Math.min(last ? OWN_SERVER_MAX_MS : OWN_SERVER_MAX_WITH_BACKUP_MS, STT_TIMEOUT_MS + Math.floor(seconds) * 2000)
/** About what a second of recording takes at the usual rate of the recorder. */
const BYTES_PER_SECOND = 13_000
/** A long dictation takes longer to send and to transcribe: a second more for every second of it. */
function cloudTimeout(bytes: number, patient: boolean, last: boolean): number {
  const max = patient ? PATIENT_TIMEOUT_MS : last ? OWN_SERVER_MAX_MS : OWN_SERVER_MAX_WITH_BACKUP_MS
  return Math.min(max, STT_TIMEOUT_MS + Math.floor(bytes / BYTES_PER_SECOND) * 1000)
}
/** Often enough for the watchdog, which gives up after a minute without a sign. */
const STILL_RUNNING_MS = 20_000

/** `work` has its own time limit, so until then the watchdog must not take it for a hung one. */
async function withSigns<T>(onActivity: (() => void) | undefined, work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => onActivity?.(), STILL_RUNNING_MS)
  try {
    return await work()
  } finally {
    clearInterval(timer)
  }
}

export async function transcribeAudio(
  audioBuffer: Buffer,
  storedName: string,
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
  options: { fromDictation?: boolean; /** Where the audio is when this fails: in the history, or waiting on the bar (dictation/unsaved.ts). */ kept?: KeptWhere; /** The user picked this one by name: nobody else gets the audio. */ only?: ProviderId; /** Its place in the history, where it is noted who got the audio. */ recordingId?: string; /** Told before each place gets the audio. */ onAsk?: (place: string) => void; /** A failure is no news yet: the same audio is sent once more at the end. */ quiet?: boolean; /** How long it is, when that is known and the bytes do not say it. */ seconds?: number; /** A file of the user, which can be much larger than a dictation. */ ofTheUser?: boolean } = {}
): Promise<string> {
  const filename = nameByContent(storedName, audioBuffer)
  let settings: AppSettings
  try {
    settings = getEffectiveSettings()
  } catch (err) {
    if (!options.quiet) notifyTranscriptionFailure([recordTranscriptionError(err as Error, 'settings')], options.kept)
    throw err
  }
  const noteActivity = options.fromDictation ? noteTranscriptionActivity : undefined

  const chain = options.only ? [options.only] : chosenProviders(settings)
  if (chain.length === 0) {
    const err = new Error('The on-device model is switched off, and no other provider is turned on. Open Settings to choose one.')
    recordTranscriptionError(err, 'parakeet')
    if (!options.quiet) notifyTranscriptionFailure([describeTranscriptionError(err, 'parakeet')], options.kept)
    throw err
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
    if (provider === 'openai' && isProviderConfigured(settings, provider)) {
      try {
        refuseTooBigForOpenAi(audio.buffer, 'recording')
      } catch (err) {
        firstError ??= err as Error
        failures.push(describeTranscriptionError(err as Error, provider))
        continue
      }
    }
    if (options.ofTheUser && isProviderConfigured(settings, provider)) {
      try {
        refuseTooBigFile(provider, audio.buffer.length)
      } catch (err) {
        firstError ??= err as Error
        failures.push(describeTranscriptionError(err as Error, provider))
        continue
      }
    }
    // Before it is sent, so that it is true when the provider fails too. One without a key gets nothing.
    if (isProviderConfigured(settings, provider)) {
      const place = placeOf(provider, settings)
      options.onAsk?.(place)
      if (options.recordingId) await noteAudioWentTo(options.recordingId, place)
    }
    try {
      const send = async (): Promise<string> => {
        throwIfCancelled()
        return transcribeWithProvider(settings, provider, audio.buffer, audio.filename, noteActivity, options.fromDictation !== true, i === configuredChain.length - 1)
      }
      // With another provider behind it there is no need to wait.
      text = i === configuredChain.length - 1 ? await withOneRetry(send, noteActivity) : await send()
      noteTranscriptionAnswer(settings, provider)
      // PACZKA METERING (v1.6): report usage after every successful STT call,
      // including local/self-hosted (isLocal forces cost to 0 there, but the
      // request/audio-seconds counters still stay complete). recordSTT()
      // never throws, so this can't turn a metering hiccup into a broken
      // transcription.
      recordSTT({
        provider,
        audioSeconds: options.seconds || (wavAudio
          ? estimateAudioSeconds(wavAudio.buffer, wavAudio.filename)
          : estimateAudioSeconds(audio.buffer, audio.filename)),
        ...(provider === 'openai' ? { model: lastOpenAiSttModel() } : {}),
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
      throwIfCancelled() // nobody else gets it, and there is nothing to report
      const e = err instanceof Error ? err : new Error(String(err))
      noteTranscriptionAnswer(settings, provider, e)
      if (!firstError) firstError = e
      failures.push(describeTranscriptionError(e, provider))
    }
  }

  if (text === null) {
    const finalError = firstError || new Error('No providers configured. Open Settings to set up a provider.')
    if (!options.quiet) notifyTranscriptionFailure(failures.length ? failures : [describeTranscriptionError(finalError, configuredChain[0] ?? 'unknown')], options.kept)
    throw finalError
  }

  // Cleanup runs AFTER the STT chain and is fail-soft: a cleanup problem must
  // never discard a good transcript or re-bill the next STT provider.
  if (isCancelled()) return expandSnippets(text, settings.snippets) // for the history; nothing more is sent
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
    return chosenProviders(settings).some((id) => isProviderConfigured(settings, id))
  } catch {
    return true
  }
}

/**
 * The `prompt` every prompt-accepting STT provider (openai, selfhosted,
 * replicate, groq, mistral) sends: the user's transcription prompt with the
 * active custom vocabulary appended as an exact-spelling hint. Keeping this in
 * one place means the wording — which providers bias their decoding on — can't
 * drift between backends. ElevenLabs/Deepgram/AssemblyAI don't take a prompt;
 * they get the raw vocabulary as keyterms instead (see elevenLabsTranscribe).
 */
function buildVocabPrompt(settings: AppSettings, onlyOwnWords = false): string {
  const basePrompt = settings.transcriptionPrompt || DEFAULT_PROMPT
  const vocab = onlyOwnWords ? settings.customVocabulary?.trim() : getActiveVocabulary(settings)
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
  patient = false,
  /** Nobody is asked after this one. */
  last = true
): Promise<string> {
  const timeout = cloudTimeout(audioBuffer.length, patient, last)

  if (provider === 'elevenlabs') {
    const apiKey = settings.elevenlabsApiKey
    if (!apiKey) {
      const err = new Error('No ElevenLabs API key configured. Open Settings to set it.')
      recordTranscriptionError(err, 'elevenlabs')
      throw err
    }
    const vocab = getActiveVocabulary(settings)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    return withSigns(onActivity, () => elevenLabsTranscribe(apiKey, audioBuffer, filename, vocab, lang, timeout))
  }

  if (provider === 'parakeet') {
    if (!parakeetAllowed(settings)) {
      throw new Error('On-device Parakeet is experimental and disabled. Enable it in Settings > Experimental.')
    }
    // Any runtime/model error propagates as a provider error so the chain falls through.
    return parakeetTranscribe(audioBuffer, { language: settings.transcriptionLanguage })
  }

  if (provider === 'selfhosted') {
    const entered = settings.openaiBaseUrl?.trim()
    // A slash or the path of the request at the end is left out, as in serverCheck.ts.
    const baseUrl = serverOrigin(entered) ? fullAddress(entered) : entered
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
    const model = settings.whisperModel?.trim() || ANY_MODEL
    // Small models put the built-in English terms into Polish speech, so they get only the words the person added.
    const prompt = buildVocabPrompt(settings, true)
    const lang = settings.transcriptionLanguage?.trim() || 'auto'
    // whisper.cpp uses /inference, OpenAI-compatible servers use /v1/audio/transcriptions
    const endpoint = baseUrl.includes('/v1') ? `${baseUrl}/audio/transcriptions` : `${baseUrl}/inference`
    // Bearer token for a private/self-hosted server that requires auth — empty
    // (the default) preserves today's no-Authorization-header behavior.
    // Only for the server it was entered for: a wrong address must not get it.
    const sttApiKey = settings.sttApiKeyServer === serverOrigin(baseUrl) ? settings.sttApiKey?.trim() || '' : ''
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
    const ownTimeout = patient ? PATIENT_TIMEOUT_MS : ownServerTimeout(estimateAudioSeconds(audioBuffer, filename), last)
    return withSigns(onActivity, () => whisperTranscribe(sttApiKey, audioBuffer, filename, prompt, endpoint, modelFor(baseUrl, model), true, lang, ownTimeout))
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
    return withSigns(onActivity, () => replicateTranscribe(apiKey, model, audioBuffer, prompt, lang, Math.max(timeout, REPLICATE_TIMEOUT_MS)))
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
    return withSigns(onActivity, () => groqTranscribe(apiKey, audioBuffer, filename, prompt, model, lang, timeout))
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
    return withSigns(onActivity, () => deepgramTranscribe(apiKey, audioBuffer, model, lang, timeout))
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
    return withSigns(onActivity, () => assemblyAITranscribe(apiKey, audioBuffer, model, lang, onActivity, timeout))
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
    return withSigns(onActivity, () => mistralTranscribe(apiKey, audioBuffer, filename, prompt, model, lang, timeout))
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
  return withSigns(onActivity, () => openAiTranscribe(apiKey, audioBuffer, filename, prompt, lang, onActivity, timeout))
}
