import { apiError } from '../apiError'
import { recordTranscriptionError } from '../errorHandler'
import { audioMimeFromFilename } from '../llm/audioMime'
import { isDev } from './common'

/** Speech-to-text models on Replicate. */

const REPLICATE_API_BASE = 'https://api.replicate.com/v1'

// Prefer: wait caps at 60s server-side (Replicate HTTP API docs); a dictation
// clip is short, so this is generous headroom for the client-side abort.
const REPLICATE_TIMEOUT_MS = 55_000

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
export async function replicateTranscribe(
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
    // Our own timeout aborts the fetch ("This operation was aborted"): say what happened,
    // like the other providers' 45 s timeouts do.
    const error = controller.signal.aborted
      ? new Error(`Replicate transcription request timed out after ${REPLICATE_TIMEOUT_MS / 1000}s`)
      : err instanceof Error ? err : new Error(String(err))
    recordTranscriptionError(error, 'replicate')
    throw error
  } finally {
    clearTimeout(timeout)
  }

  const rawText = await response.text()

  if (!response.ok) {
    if (isDev()) console.error(`[Whisperio] Replicate API error body: ${rawText}`)
    const err = apiError('Replicate', response.status, rawText, response.headers?.get('retry-after'))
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
