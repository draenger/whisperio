/** A named instruction for "Clean up" on a recording. The user can change, remove and add them. */
export interface CleanupTemplate {
  id: string
  name: string
  prompt: string
}

// Seed presets for the on-demand cleanup template picker (RecordingsPanel).
// Prompts are written in English but are language-agnostic in effect: each
// one explicitly tells the model to keep the input's language and never
// translate — see buildFormatMessages() in llm/prompts.ts, which also adds
// its own "keep the language" instruction on top of these regardless.
export const DEFAULT_CLEANUP_TEMPLATES: CleanupTemplate[] = [
  {
    id: 'email',
    name: 'Email',
    prompt:
      'Reformat this text into a polite, well-structured email. Keep the original language — do not translate. ' +
      'Add a brief greeting and sign-off if none are present. Preserve the meaning; do not invent details.'
  },
  {
    id: 'notes',
    name: 'Notes',
    prompt:
      'Reformat this text into concise, well-organized bullet-point notes. Keep the original language — do not ' +
      'translate. Group related points together and drop filler, but never drop meaningful content.'
  },
  {
    id: 'tasks',
    name: 'Task list',
    prompt:
      'Reformat this text into a checklist of concrete action items, one per line. Keep the original language — ' +
      'do not translate. Extract only actionable tasks; drop filler and commentary that isn\'t a task.'
  },
  {
    id: 'message',
    name: 'Message',
    prompt:
      'Reformat this text into a short, casual chat message, as if sending it to a colleague or friend. Keep the ' +
      'original language — do not translate. Keep it brief and natural.'
  },
  {
    id: 'bullets',
    name: 'Key points',
    prompt:
      'Summarize this text into 3 to 6 short bullet points with the key points and any action items. Start each one ' +
      'with "- ". Keep the original language — do not translate. Do not add information that is not in the text.'
  },
  {
    id: 'summary',
    name: 'Summary',
    prompt:
      'Summarize this text into one well-structured paragraph of 3 to 5 sentences with what a reader would need to ' +
      'know. Keep the original language — do not translate. Do not add information that is not in the text, and do ' +
      'not write it as a list.'
  }
]

/** How long a description for the AI may be. */
export const MAX_DESCRIPTION = 2000

/** The ready-made ones that are not on the list: removed, or newer than the settings file. Never added by themselves. */
export const missingTemplates = (have: readonly CleanupTemplate[]): CleanupTemplate[] =>
  DEFAULT_CLEANUP_TEMPLATES.filter((t) => !have.some((h) => h.id === t.id))
