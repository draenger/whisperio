/**
 * Every OpenAI model the app names, in one place: when OpenAI retires one, change it here.
 * Dates and replacements: https://developers.openai.com/api/docs/deprecations (read on 2027-01-01).
 */

/** AI cleanup and Command Mode, when the user has not chosen a model. */
export const OPENAI_TEXT_MODEL = 'gpt-6-luna'
/** USD per million tokens. */
export const OPENAI_TEXT_PRICE = { in: 0.1, out: 0.5 }

export const OPENAI_STT_MODEL = 'gpt-transcribe'
/** Used once when the new one is refused, as long as it exists. */
export const OPENAI_STT_OLD = { model: 'gpt-4o-transcribe', until: Date.UTC(2027, 1, 26) }
/** The only one that tells speakers apart. OpenAI names no replacement. */
export const OPENAI_SPEAKERS = { model: 'gpt-4o-transcribe-diarize', until: Date.UTC(2027, 1, 26) }
/** USD per minute of audio. */
export const OPENAI_STT_PRICE: Record<string, number> = { 'gpt-transcribe': 0.0045, 'gpt-4o-transcribe': 0.006, 'gpt-4o-mini-transcribe': 0.003 }

/** Gone already, or on 2027-01-14: gpt-4o, gpt-4o-mini, gpt-4.1 (mini, nano), gpt-5, gpt-5-mini, o4-mini, and their dated names. */
const RETIRED_TEXT = /^(gpt-4o(-mini)?|gpt-4\.1(-mini|-nano)?|gpt-5(-mini)?|o4-mini)(-\d{4}-\d\d-\d\d)?$/

/** OpenAI itself, not a server with the same interface at an address the user entered. */
export function isOpenAiItself(baseUrl: string | undefined): boolean {
  if (!baseUrl?.trim()) return true
  try {
    return new URL(baseUrl.trim()).hostname === 'api.openai.com'
  } catch {
    return false
  }
}

/** The saved model, or its replacement when OpenAI retires it. On another server the same name may mean something else. */
export function currentTextModel(s: { aiProvider?: string; aiBaseUrl?: string; aiModel?: string }): string | undefined {
  const openai = (!s.aiProvider || s.aiProvider === 'openai') && isOpenAiItself(s.aiBaseUrl)
  return openai && RETIRED_TEXT.test(s.aiModel?.trim() ?? '') ? OPENAI_TEXT_MODEL : s.aiModel
}

/** An answer that means: there is no such model for this key. */
export const isModelMissing = (status: number, body: string): boolean => status === 404 || body.includes('model_not_found')
