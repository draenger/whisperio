/**
 * Every Claude model the app names, in one place.
 * Dates: https://platform.claude.com/docs/en/about-claude/model-deprecations (read on 2027-01-01).
 */
export const CLAUDE_TEXT_MODEL = 'claude-haiku-5-5'
/** USD per million tokens, for a text of up to 100 000 tokens. */
export const CLAUDE_TEXT_PRICE = { in: 0.1, out: 0.5 }

/** Gone already, or on 2027-01-22 (Opus 4.5). The replacement is of the same kind and does not cost more. */
const RETIRED: [RegExp, string][] = [
  [/^claude-(2|instant|3(-5)?-haiku)/, CLAUDE_TEXT_MODEL],
  [/^claude-(3(-[57])?-sonnet|sonnet-4(-5)?(-\d{8}|-0|-latest)?$)/, 'claude-sonnet-5'],
  [/^claude-(3-opus|opus-4(-[15])?(-\d{8}|-0|-latest)?$)/, 'claude-opus-4-8']
]

/** The saved model, or its replacement when Anthropic has retired it. */
export const currentClaudeModel = (model: string): string => RETIRED.find(([old]) => old.test(model.trim()))?.[1] ?? model

/** From 4.6 on a model is told how much to think; from 4.7 on a temperature is an error. */
export const takesEffort = (model: string): boolean => /^claude-[a-z]+-(4-[6-9]|[5-9])(-|$)/.test(model)
