import { recordTranscriptionError } from '../errorHandler'
import { PROVIDER_LABELS } from './chosen'
import type { ProviderId } from '../settingsManager'

/**
 * What a provider takes at most when a file goes along with the request, in bytes. OpenAI has its own check (openai.ts);
 * the others take far more than a file may have here (soundFile.ts).
 */
const MOST: Partial<Record<ProviderId, { bytes: number; words: string }>> = {
  // 25 MB with the rest of the request, as with OpenAI. https://console.groq.com/docs/speech-to-text
  groq: { bytes: 26_000_000, words: '25 MB together with the request' },
  // MAX_DATA_URI_SIZE of their own client: https://github.com/replicate/replicate-javascript/blob/main/lib/util.js
  replicate: { bytes: 10_000_000, words: '10 MB' }
}

/** Says it before anything is sent. */
export function refuseTooBigFile(provider: ProviderId, bytes: number): void {
  const most = MOST[provider]
  if (!most || bytes <= most.bytes) return
  const err = new Error(`This file is too large for ${PROVIDER_LABELS[provider]}, which takes at most ${most.words}. Cut it into parts, or choose another provider in Settings.`)
  recordTranscriptionError(err, provider)
  throw err
}
