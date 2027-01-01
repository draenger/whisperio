import { aiRecipient, hostOf, undecidedAiServer } from '../shared/aiServer'
import { MAX_DESCRIPTION } from '../shared/cleanupTemplates'
import { chosenProvider, hint } from './daySummary'
import { writeInstruction } from './postprocess'
import { getEffectiveSettings } from './secure/keyAccessor'

export type TemplateResult = { ok: true; prompt: string } | { ok: false; message: string }
const TIMEOUT_MS = 60_000
const no = (message: string): TemplateResult => ({ ok: false, message })

/**
 * Turns "what I want, in my own words" into an instruction for a cleanup template. Only the description is sent.
 * `goesTo` is the recipient the screen named: when the saved settings say another one, nothing is sent.
 */
export async function writeTemplate(description: unknown, goesTo: unknown): Promise<TemplateResult> {
  const text = typeof description === 'string' ? description.trim() : ''
  if (!text) return no('Describe the style first.')
  if (text.length > MAX_DESCRIPTION) return no('The description is too long.')
  let settings: ReturnType<typeof getEffectiveSettings>
  try {
    settings = getEffectiveSettings()
  } catch (err) {
    return no((err as Error).message) // Unknown settings: nothing is sent.
  }
  if (!settings.cleanupEnabled) return no('Turn on AI cleanup to use this.')
  const undecided = undecidedAiServer(settings)
  if (undecided) return no(`Choose below which key ${hostOf(undecided)} gets. Until then nothing is sent there.`)
  const to = aiRecipient(settings)
  if (to.name !== goesTo) return no('The AI provider has just changed. Please try again.')
  const provider = await chosenProvider(settings)
  const result = await writeInstruction(text, provider, AbortSignal.timeout(TIMEOUT_MS))
  if (!provider || !result.ok) return no(`${to.onDevice ? 'The local model' : to.name} did not write an instruction. ${hint(settings)}`)
  return { ok: true, prompt: result.text }
}
