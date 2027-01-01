// STT provider client: Groq (v1.6 parity with the mobile app's GroqProvider.swift).
//
// Cloud transcription via Groq's OpenAI-compatible audio/transcriptions endpoint
// (BYO key) — fastest hosted Whisper inference. Same request/response shape as
// the OpenAI STT path in transcribe.ts (multipart form: file + model + optional
// prompt/language, JSON `{ text }` response), just a fixed Groq base URL and
// Groq's own model catalog. Mirrors mobile/WhisperioApp/Sources/WhisperioApp/Engine/GroqProvider.swift.
import { apiError } from '../apiError'
import { onCancelled } from '../stt/cancel'
import { STT_TIMEOUT_MS } from '../stt/common'
import { net, app } from 'electron'
import { guardRedirects, GUARDED_REDIRECT } from './redirectGuard'
import { audioMimeFromFilename } from './audioMime'
import { recordTranscriptionError } from '../errorHandler'

const GROQ_STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
export const DEFAULT_GROQ_MODEL = 'whisper-large-v3-turbo'

interface TranscribeResult {
  text: string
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

// SECURITY: this multipart/form-data body is hand-built rather than going
// through a library that quotes/escapes field values — so every value
// interpolated into a `Content-Disposition` header or form field (filename,
// model, prompt, language) MUST go through this first. `filename` in
// particular arrives from the renderer over the `dictation:transcribe` IPC
// handler (main/index.ts) with no prior validation, so a `"` or a bare CR/LF
// there could otherwise break out of `filename="..."` and inject extra
// headers or multipart parts into the outbound request. Strips CR/LF
// entirely and escapes `"` per the standard multipart quoted-string
// convention. Duplicated per-file rather than shared — see transcribe.ts's
// isDev() doc comment for why (importing it from transcribe.ts here would
// also create a circular import, since transcribe.ts imports groqTranscribe
// from this file).
function sanitizeMultipartField(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"')
}

export function groqTranscribe(
  apiKey: string,
  audioBuffer: Buffer,
  filename: string,
  prompt: string,
  model: string,
  language = 'auto',
  timeoutMs = STT_TIMEOUT_MS
): Promise<string> {
  const apiModel = sanitizeMultipartField(model?.trim() || DEFAULT_GROQ_MODEL)
  const safeFilename = sanitizeMultipartField(filename)
  const boundary = `----Whisperio${Date.now()}`
  const parts: Buffer[] = []

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${audioMimeFromFilename(filename, audioBuffer)}\r\n\r\n`
  ))
  parts.push(audioBuffer)
  parts.push(Buffer.from('\r\n'))

  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${apiModel}\r\n`
  ))
  if (prompt) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${sanitizeMultipartField(prompt)}\r\n`
    ))
  }
  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${sanitizeMultipartField(language)}\r\n`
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
        const err = new Error(`Groq transcription request timed out after ${timeoutMs / 1000}s`)
        recordTranscriptionError(err, 'groq')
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

    const request = net.request({ method: 'POST', url: GROQ_STT_URL, redirect: GUARDED_REDIRECT })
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
          if (isDev()) console.error(`[Whisperio] Groq API error body: ${responseBody}`)
          const err = apiError('Groq', response.statusCode, responseBody, response.headers?.['retry-after'])
          recordTranscriptionError(err, 'groq')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as TranscribeResult
          settle(resolve)(data.text)
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'groq')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'groq')
        settle(reject)(err)
      })
    })

    guardRedirects(request, GROQ_STT_URL, (err) => {
      recordTranscriptionError(err, 'groq')
      settle(reject)(err)
    })
    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'groq')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
    // First the answer: an ended request would look like a failure.
    onCancelled((err) => { settle(reject)(err); request.abort() })
  })
}
