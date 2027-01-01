// STT provider client: AssemblyAI (v1.6 parity with the mobile app's AssemblyAIProvider.swift).
//
// Cloud transcription via AssemblyAI (BYO key). Universal models — a
// three-step async flow: upload the raw audio, create a transcript job, then
// poll until it completes. Uses fetch (netFetch.ts), because
// this is a multi-call JSON flow, not a single multipart upload. Mirrors
// mobile/WhisperioApp/Sources/WhisperioApp/Engine/AssemblyAIProvider.swift.
import { app } from 'electron'
import { recordTranscriptionError } from '../errorHandler'
import { netFetch } from '../netFetch'
import { onCancelled, throwIfCancelled } from '../stt/cancel'
import { PATIENT_TIMEOUT_MS } from '../stt/common'
import { markRetryable } from '../stt/retry'
import { assemblyAISegments, type SpeakerSegment, type AssemblyAIUtterance } from '../dictation/conversation'

export interface DiarizedResult {
  segments: SpeakerSegment[]
  text: string
}

const ASSEMBLYAI_BASE = 'https://api.assemblyai.com/v2'
/**
 * The second one is for the languages that the first does not know. Without it a recording in such a language, found by
 * language detection, is still given to the first. https://www.assemblyai.com/docs/pre-recorded-audio (read on 2027-01-01)
 */
export const DEFAULT_ASSEMBLYAI_MODELS = ['assemblyai-stt-3-7', 'universal-2']
/** Old names, and models that go away in February and March 2027. */
const OLD_MODELS = new Set(['', 'best', 'nano', 'universal', 'slam-1', 'universal-3-pro', 'universal-3-5-pro'])
// Poll every 2s, up to ~5 minutes, before giving up on a stuck job — same
// budget as the mobile provider. A conversation can last an hour: it gets three times as long, and its upload too.
const POLL_INTERVAL_MS = 2_000
const MAX_POLLS = 150
const MAX_POLLS_CONVERSATION = 450
const REQUEST_TIMEOUT_MS = 30_000

interface UploadResponse {
  upload_url?: string
}

interface JobResponse {
  id?: string
  status?: string
  text?: string
  error?: string
  utterances?: AssemblyAIUtterance[]
}

// True only in unpackaged (development) builds — see transcribe.ts's isDev()
// doc comment for why this is duplicated per-file rather than shared.
function isDev(): boolean {
  try {
    return !app.isPackaged
  } catch {
    return false
  }
}

async function assemblyRequest(url: string, init: RequestInit, step: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  onCancelled(() => controller.abort())
  let response: Response
  let rawText: string
  try {
    response = await netFetch(url, { ...init, signal: controller.signal })
    rawText = await response.text() // it can hang here too
  } catch (err) {
    throwIfCancelled()
    const error = controller.signal.aborted
      ? new Error(`AssemblyAI ${step} request timed out after ${timeoutMs / 1000}s`)
      : err instanceof Error ? err : new Error(String(err))
    recordTranscriptionError(error, 'assemblyai')
    throw error
  } finally {
    clearTimeout(timeout)
  }

  if (!response.ok) {
    if (isDev()) console.error(`[Whisperio] AssemblyAI ${step} error body: ${rawText}`)
    const err = new Error(`AssemblyAI ${step} error ${response.status}`)
    // Only the first step: later the audio is there already, and starting over would send it twice.
    if (step === 'upload') markRetryable(err, response.status, response.headers?.get('retry-after'))
    recordTranscriptionError(err, 'assemblyai')
    throw err
  }
  try {
    return JSON.parse(rawText) as Record<string, unknown>
  } catch {
    const err = new Error(`Failed to parse AssemblyAI ${step} response (HTTP ${response.status})`)
    recordTranscriptionError(err, 'assemblyai')
    throw err
  }
}

async function assemblyAIRun(
  apiKey: string,
  audioBuffer: Buffer,
  model: string,
  language: string,
  speakerLabels: boolean,
  onActivity?: () => void,
  uploadTimeoutMs = REQUEST_TIMEOUT_MS
): Promise<JobResponse> {
  const wanted = model?.trim() ?? ''

  // 1. Upload the raw audio; the response carries a private URL for step 2.
  const uploaded = (await assemblyRequest(
    `${ASSEMBLYAI_BASE}/upload`,
    {
      method: 'POST',
      headers: { authorization: apiKey, 'Content-Type': 'application/octet-stream' },
      body: audioBuffer
    },
    'upload',
    speakerLabels ? PATIENT_TIMEOUT_MS : uploadTimeoutMs
  )) as UploadResponse
  const audioUrl = uploaded.upload_url
  if (!audioUrl) {
    const err = new Error('AssemblyAI upload did not return an upload_url.')
    recordTranscriptionError(err, 'assemblyai')
    throw err
  }

  // 2. Create the transcript job.
  const auto = language === 'auto' || !language
  const jobBody: Record<string, unknown> = {
    audio_url: audioUrl,
    speech_models: OLD_MODELS.has(wanted) ? DEFAULT_ASSEMBLYAI_MODELS : [wanted],
    language_detection: auto ? true : undefined,
    language_code: auto ? undefined : language,
    speaker_labels: speakerLabels || undefined
  }
  const job = (await assemblyRequest(
    `${ASSEMBLYAI_BASE}/transcript`,
    {
      method: 'POST',
      headers: { authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(jobBody)
    },
    'transcript'
  )) as JobResponse
  if (!job.id) {
    const err = new Error('AssemblyAI did not return a transcript job id.')
    recordTranscriptionError(err, 'assemblyai')
    throw err
  }

  // 3. Poll until the job settles.
  for (let i = 0; i < (speakerLabels ? MAX_POLLS_CONVERSATION : MAX_POLLS); i++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    throwIfCancelled()
    const state = (await assemblyRequest(
      `${ASSEMBLYAI_BASE}/transcript/${job.id}`,
      { method: 'GET', headers: { authorization: apiKey } },
      'status'
    )) as JobResponse
    onActivity?.() // poll answered: job is genuinely in progress
    if (state.status === 'completed') {
      if (typeof state.text !== 'string') {
        const err = new Error('AssemblyAI returned no transcript.')
        recordTranscriptionError(err, 'assemblyai')
        throw err
      }
      return state
    }
    if (state.status === 'error') {
      const err = new Error(`AssemblyAI failed: ${state.error ?? 'unknown error'}`)
      recordTranscriptionError(err, 'assemblyai')
      throw err
    }
    // queued / processing — keep polling
  }

  const timeoutErr = new Error('AssemblyAI timed out waiting for the transcript.')
  recordTranscriptionError(timeoutErr, 'assemblyai')
  throw timeoutErr
}

export async function assemblyAITranscribe(
  apiKey: string,
  audioBuffer: Buffer,
  model: string,
  language = 'auto',
  onActivity?: () => void,
  uploadTimeoutMs?: number
): Promise<string> {
  const state = await assemblyAIRun(apiKey, audioBuffer, model, language, false, onActivity, uploadTimeoutMs)
  return state.text as string
}

/**
 * Diarizing variant of assemblyAITranscribe: `speaker_labels=true` requests
 * AssemblyAI's per-utterance speaker breakdown (mirrors
 * AssemblyAIProvider.swift's diarized transcribe). Maps `utterances` ->
 * SpeakerSegment via assemblyAISegments(); `text` is the plain-transcript
 * fallback from the same job so callers always get a usable string even if
 * utterances comes back empty.
 */
export async function assemblyAITranscribeDiarized(
  apiKey: string,
  audioBuffer: Buffer,
  model: string,
  language = 'auto'
): Promise<DiarizedResult> {
  const state = await assemblyAIRun(apiKey, audioBuffer, model, language, true)
  const utterances = state.utterances ?? []
  const segments = assemblyAISegments(utterances)
  const fallbackText = (state.text as string) ?? ''
  const text = segments.length > 0 ? segments.map((s) => s.text).join(' ') : fallbackText
  return { segments, text }
}
