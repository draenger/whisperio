import { apiError } from '../apiError'
import { onCancelled } from './cancel'
import { net } from 'electron'
import { recordTranscriptionError } from '../errorHandler'
import { guardRedirects, GUARDED_REDIRECT } from '../llm/redirectGuard'
import { audioMimeFromFilename } from '../llm/audioMime'
import { buildSpeakerSegments, type DiarizedWord } from '../dictation/conversation'
import { isDev, sanitizeMultipartField, type TranscribeResult, type DiarizedResult, PATIENT_TIMEOUT_MS, STT_TIMEOUT_MS } from './common'

/** ElevenLabs Scribe. */

const ELEVENLABS_STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text'

export function elevenLabsTranscribe(apiKey: string, audioBuffer: Buffer, filename: string, vocabulary: string, language: string, timeoutMs = STT_TIMEOUT_MS): Promise<string> {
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
    `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v2\r\n`
  ))

  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language_code"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  if (vocabulary) {
    const keyterms = vocabulary.split(',').map((t) => t.trim()).filter(Boolean)
    for (const term of keyterms) {
      const safeTerm = sanitizeMultipartField(term)
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="keyterms"\r\n\r\n${safeTerm}\r\n`
      ))
    }
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<string>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error(`ElevenLabs transcription request timed out after ${timeoutMs / 1000}s`)
        recordTranscriptionError(err, 'elevenlabs')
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

    const targetUrl = ELEVENLABS_STT_URL
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    request.setHeader('xi-api-key', apiKey)
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        if (response.statusCode !== 200) {
          if (isDev()) console.error(`[Whisperio] ElevenLabs API error body: ${responseBody}`)
          const err = apiError('ElevenLabs', response.statusCode, responseBody, response.headers?.['retry-after'])
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as TranscribeResult
          // See whisperTranscribe above: a 200 with no `text` must fail, not
          // resolve `undefined` as a successful (empty) transcript.
          if (typeof data.text !== 'string') {
            const err = new Error(
              `ElevenLabs transcription response contained no text (HTTP ${response.statusCode})`
            )
            recordTranscriptionError(err, 'elevenlabs')
            settle(reject)(err)
            return
          }
          settle(resolve)(data.text)
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'elevenlabs')
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
    // First the answer: an ended request would look like a failure.
    onCancelled((err) => { settle(reject)(err); request.abort() })
  })
}

interface ElevenLabsWord {
  text: string
  start?: number
  end?: number
  type?: string
  speaker_id?: string
}

interface ElevenLabsDiarizedResponse {
  text: string
  words?: ElevenLabsWord[]
}

/**
 * Conversation mode's ElevenLabs call: same endpoint as elevenLabsTranscribe
 * with `diarize=true` (Scribe v2 — diarization needs v2), folding the
 * returned word stream into per-speaker segments via
 * dictation/conversation.ts's buildSpeakerSegments(). Mirrors
 * ElevenLabsProvider.swift's transcribeDiarized().
 */
export function elevenLabsTranscribeDiarized(
  apiKey: string,
  audioBuffer: Buffer,
  filename: string,
  vocabulary: string,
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
    `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v2\r\n`
  ))
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="diarize"\r\n\r\ntrue\r\n`
  ))

  if (language && language !== 'auto') {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="language_code"\r\n\r\n${safeLanguage}\r\n`
    ))
  }

  if (vocabulary) {
    const keyterms = vocabulary.split(',').map((t) => t.trim()).filter(Boolean)
    for (const term of keyterms) {
      const safeTerm = sanitizeMultipartField(term)
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="keyterms"\r\n\r\n${safeTerm}\r\n`
      ))
    }
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`))

  const body = Buffer.concat(parts)

  return new Promise<DiarizedResult>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        request.abort()
        const err = new Error(`ElevenLabs transcription request timed out after ${PATIENT_TIMEOUT_MS / 1000}s`)
        recordTranscriptionError(err, 'elevenlabs')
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

    const targetUrl = ELEVENLABS_STT_URL
    const request = net.request({
      method: 'POST',
      url: targetUrl,
      redirect: GUARDED_REDIRECT
    })

    request.setHeader('xi-api-key', apiKey)
    request.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`)

    const chunks: Buffer[] = []

    request.on('response', (response) => {
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf-8')
        if (response.statusCode !== 200) {
          if (isDev()) console.error(`[Whisperio] ElevenLabs API error body: ${responseBody}`)
          const err = apiError('ElevenLabs', response.statusCode, responseBody, response.headers?.['retry-after'])
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
          return
        }
        try {
          const data = JSON.parse(responseBody) as ElevenLabsDiarizedResponse
          const words: DiarizedWord[] = (data.words ?? []).map((w) => ({
            text: w.text,
            start: w.start,
            end: w.end,
            type: w.type ?? 'word',
            speakerId: w.speaker_id
          }))
          const segments = buildSpeakerSegments(words)
          const text = segments.length > 0 ? segments.map((s) => s.text).join(' ') : data.text ?? ''
          settle(resolve)({ segments, text })
        } catch {
          const err = new Error(`Failed to parse transcription response (HTTP ${response.statusCode})`)
          recordTranscriptionError(err, 'elevenlabs')
          settle(reject)(err)
        }
      })
      response.on('error', (err: Error) => {
        recordTranscriptionError(err, 'elevenlabs')
        settle(reject)(err)
      })
    })

    // Never follow a redirect that downgrades to http / changes host (would leak key + audio).
    guardRedirects(request, targetUrl, (err) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })

    request.on('error', (err: Error) => {
      recordTranscriptionError(err, 'elevenlabs')
      settle(reject)(err)
    })
    request.write(body)
    request.end()
  })
}
