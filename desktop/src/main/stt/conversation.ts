import { getActiveVocabulary, type ProviderId } from '../settingsManager'
import { getEffectiveSettings } from '../secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure } from '../errorHandler'
import { deepgramTranscribeDiarized } from '../llm/deepgram'
import { assemblyAITranscribeDiarized } from '../llm/assembly'
import { chosenForConversation, enginesToPickFrom, noConversationProviderMessage, PROVIDER_LABELS } from './chosen'
import { withOneRetry } from './retry'
import type { DiarizedResult } from './common'
import { elevenLabsTranscribeDiarized } from './elevenlabs'
import { openAITranscribeDiarized } from './openai'

/** Conversations: which provider tells the speakers apart, and what it returned. */

/** The provider that gets the conversation, or null: then the record button is off and says why. */
export const getConfiguredDiarizingProvider = chosenForConversation

export async function transcribeConversation(
  audioBuffer: Buffer,
  filename: string,
  /** The user picked this one by name: nobody else gets the audio. */
  only?: ProviderId
): Promise<DiarizedResult> {
  // Capture everything the catch needs BEFORE the try: nothing in the catch
  // may throw and mask the original error / lose the toast.
  let diarizingProvider: string = 'unknown'
  try {
    diarizingProvider = only ?? getConfiguredDiarizingProvider(getEffectiveSettings()) ?? 'unknown'
  } catch {
    /* keep 'unknown' */
  }
  try {
    return await withOneRetry(() => transcribeConversationInner(audioBuffer, filename, only))
  } catch (err) {
    // Providers only record; this single-provider flow has no fallback, so
    // notify here (after an await, in scope).
    const e = err instanceof Error ? err : new Error(String(err))
    notifyTranscriptionFailure([describeTranscriptionError(e, diarizingProvider)], true)
    throw err
  }
}

async function transcribeConversationInner(
  audioBuffer: Buffer,
  filename: string,
  only?: ProviderId
): Promise<DiarizedResult> {
  const settings = getEffectiveSettings()
  const provider = only
    ? enginesToPickFrom(settings, true).find((e) => e.id === only)?.id ?? null
    : getConfiguredDiarizingProvider(settings)

  if (!provider) {
    const err = new Error(only ? `${PROVIDER_LABELS[only]} cannot transcribe this conversation. Check its key in Settings, Providers.` : noConversationProviderMessage(settings))
    recordTranscriptionError(err, only ?? 'elevenlabs')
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
