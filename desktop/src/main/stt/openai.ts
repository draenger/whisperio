import { apiError } from '../apiError'
import { onCancelled } from './cancel'
import { net } from 'electron'
import { recordTranscriptionError } from '../errorHandler'
import { guardRedirects, GUARDED_REDIRECT } from '../llm/redirectGuard'
import { audioMimeFromFilename } from '../llm/audioMime'
import { openAISegments, type OpenAIDiarizedSegment } from '../dictation/conversation'
import { isDev, sanitizeMultipartField, PATIENT_TIMEOUT_MS, STT_TIMEOUT_MS, type TranscribeResult, type DiarizedResult } from './common'
import { isModelMissing, OPENAI_SPEAKERS, OPENAI_STT_MODEL, OPENAI_STT_OLD } from '../../shared/openaiModels'

/** OpenAI, and self-hosted servers that speak its language or whisper.cpp's. */

/**
 * whisper.cpp ends a line after about 60 characters, also inside a word, and the spaces stay: pasted into a terminal,
 * each line would be run. When nobody speaks it answers "[BLANK_AUDIO]" or "(music)", which nobody said.
 */
function tidyWhisperCpp(text: string): string {
  const oneLine = text.replace(/\r?\n/g, '').trim()
  return /^(\s*(>>|\[[^\]]*\]|\([^)]*\)))+$/.test(oneLine) ? '' : oneLine
}

export const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1'

export function whisperTranscribe(apiKey: string, audioBuffer: Buffer, filename: string, prompt: string, baseUrl: string, model: string, directUrl = false, language = 'auto', timeoutMs = STT_TIMEOUT_MS): Promise<string> {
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

  // An own server gets them too: it may hold several models. whisper.cpp reads the prompt and skips the model.
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${safeModel}\r\n`
  ))
  if (prompt) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${safePrompt}\r\n`
    ))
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
        const err = new Error(`${errLabel} transcription request timed out after ${timeoutMs / 1000}s`)
        recordTranscriptionError(err, errProvider)
        reject(err)
      }
    }, timeoutMs)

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
          const err: Refusal = apiError(errLabel, response.statusCode, responseBody, response.headers?.['retry-after'])
          const missing = isModelMissing(response.statusCode, responseBody)
          if (!directUrl && (missing || response.statusCode === 400)) err.refused = { missing }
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
          settle(resolve)(targetUrl.endsWith('/inference') ? tidyWhisperCpp(data.text) : data.text)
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

    // Never follow a redirect to another server (would leak key + audio).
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
    // First the answer: an ended request would look like a failure.
    onCancelled((err) => { settle(reject)(err); request.abort() })
  })
}

/** Set on the error when OpenAI did not take the request as it was. `missing` = because of the model. */
type Refusal = Error & { refused?: { missing: boolean } }

/** What the last transcription by OpenAI was made with, for the cost. */
let openAiSttUsed = OPENAI_STT_MODEL
export const lastOpenAiSttModel = (): string => openAiSttUsed
/** The key for which the new model does not exist, so that not every dictation is sent twice. Until the next start. */
let keyWithoutNewModel: string | null = null

/** OpenAI refuses more than 25 MB with everything that belongs to the request. */
const OPENAI_MAX_BYTES = 26_000_000

/** Say it before anything is sent. It is not cut in two: a word could be lost there, and the speakers of the parts could not be matched. */
export function refuseTooBigForOpenAi(audio: Buffer, what: 'conversation' | 'recording'): void {
  if (audio.length <= OPENAI_MAX_BYTES) return
  const way = what === 'conversation' ? 'Transcribe it again with ElevenLabs, Deepgram or AssemblyAI.' : 'Choose another provider in Settings.'
  const megabytes = Math.ceil(audio.length / 1_048_576)
  const err = new Error(megabytes > 25
    ? `This ${what} has ${megabytes} MB, and OpenAI takes at most 25 MB. ${way}`
    : `This ${what} is a little too large: OpenAI takes at most 25 MB together with the request. ${way}`)
  recordTranscriptionError(err, 'openai')
  throw err
}

/** With the new model; once more with the old one when OpenAI refuses, as long as the old one exists. */
export async function openAiTranscribe(apiKey: string, audio: Buffer, filename: string, prompt: string, language: string, onActivity?: () => void, timeoutMs = STT_TIMEOUT_MS): Promise<string> {
  const models = [OPENAI_STT_MODEL]
  if (Date.now() < OPENAI_STT_OLD.until) models.push(OPENAI_STT_OLD.model)
  if (models.length > 1 && keyWithoutNewModel === apiKey) models.reverse()
  let first: unknown
  for (const model of models) {
    try {
      onActivity?.()
      const text = await whisperTranscribe(apiKey, audio, filename, prompt, DEFAULT_OPENAI_BASE, model, false, language, timeoutMs)
      openAiSttUsed = model
      if (model === OPENAI_STT_MODEL) keyWithoutNewModel = null
      else if ((first as Refusal | undefined)?.refused?.missing) keyWithoutNewModel = apiKey
      return text
    } catch (err) {
      first ??= err
      if (!(err as Refusal).refused) break
    }
  }
  throw first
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
export function openAITranscribeDiarized(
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
        const err = new Error(`OpenAI transcription request timed out after ${PATIENT_TIMEOUT_MS / 1000}s`)
        recordTranscriptionError(err, 'openai')
        reject(err)
      }
    }, PATIENT_TIMEOUT_MS)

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
          const err = gone ? new Error(NO_SPEAKERS_MESSAGE) : apiError('OpenAI', response.statusCode, responseBody, response.headers?.['retry-after'])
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

    // Never follow a redirect to another server (would leak key + audio).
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
