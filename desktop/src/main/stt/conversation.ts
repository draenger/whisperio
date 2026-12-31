import { AppSettings, getActiveVocabulary, type ProviderId } from '../settingsManager'
import { getEffectiveSettings } from '../secure/keyAccessor'
import { recordTranscriptionError, describeTranscriptionError, notifyTranscriptionFailure } from '../errorHandler'
import { deepgramTranscribeDiarized } from '../llm/deepgram'
import { assemblyAITranscribeDiarized } from '../llm/assembly'
import type { DiarizedResult } from './common'
import { elevenLabsTranscribeDiarized } from './elevenlabs'
import { openAITranscribeDiarized } from './openai'

/** Conversations: which provider tells the speakers apart, and what it returned. */

/**
 * Conversation mode (group/multi-speaker transcription) — mirrors the mobile
 * app's `SettingsStore.makeConversationTranscriber()` (see
 * Engine/SettingsStore.swift): the first diarization-capable provider that's
 * actually configured, in the fixed order ElevenLabs -> OpenAI -> Deepgram ->
 * AssemblyAI. Unlike transcribeAudio()'s chain, there is no "fall through the
 * user's whole providerChain" behavior here — only these four engines can
 * diarize at all, so a non-diarizing primary provider (Groq, …) is simply
 * skipped for this purpose. Returns null when no diarizing provider is
 * configured, so callers (the IPC handler / renderer) can show the same
 * "add a key" guard the mobile app's Conversation record button shows.
 */
export function getConfiguredDiarizingProvider(settings: AppSettings): ProviderId | null {
  if (settings.elevenlabsApiKey) return 'elevenlabs'
  if (settings.openaiApiKey) return 'openai'
  if (settings.deepgramApiKey) return 'deepgram'
  if (settings.assemblyaiApiKey) return 'assemblyai'
  return null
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
      'Add an ElevenLabs, OpenAI, Deepgram or AssemblyAI key to transcribe conversations. Open Settings to set one up.'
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
