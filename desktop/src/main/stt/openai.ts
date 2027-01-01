import { apiError } from '../apiError'
import { net } from 'electron'
import { recordTranscriptionError } from '../errorHandler'
import { guardRedirects, GUARDED_REDIRECT } from '../llm/redirectGuard'
import { audioMimeFromFilename } from '../llm/audioMime'
import { openAISegments, type OpenAIDiarizedSegment } from '../dictation/conversation'
import { isDev, sanitizeMultipartField, STT_TIMEOUT_MS, type TranscribeResult, type DiarizedResult } from './common'

/** OpenAI, and self-hosted servers that speak its language or whisper.cpp's. */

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
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${safeLanguage}\r\n`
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
          const err = apiError(errLabel, response.statusCode, responseBody, response.headers?.['retry-after'])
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
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\ngpt-4o-transcribe-diarize\r\n`
  ))
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\ndiarized_json\r\n`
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
          const err = apiError('OpenAI', response.statusCode, responseBody, response.headers?.['retry-after'])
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
