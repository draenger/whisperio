import { getActiveVocabulary } from '../settingsManager'
import { getEffectiveSettings } from '../secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure } from '../errorHandler'
import { deepgramTranscribeDiarized } from '../llm/deepgram'
import { assemblyAITranscribeDiarized } from '../llm/assembly'
import { chosenForConversation, noConversationProviderMessage } from './chosen'
import { withOneRetry } from './retry'
import type { DiarizedResult } from './common'
import { elevenLabsTranscribeDiarized } from './elevenlabs'
import { openAITranscribeDiarized } from './openai'

/** Conversations: which provider tells the speakers apart, and what it returned. */

/** The provider that gets the conversation, or null: then the record button is off and says why. */
export const getConfiguredDiarizingProvider = chosenForConversation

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
    return await withOneRetry(() => transcribeConversationInner(audioBuffer, filename))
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
  filename: string
): Promise<DiarizedResult> {
  const settings = getEffectiveSettings()
  const provider = getConfiguredDiarizingProvider(settings)

  if (!provider) {
    const err = new Error(noConversationProviderMessage(settings))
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
