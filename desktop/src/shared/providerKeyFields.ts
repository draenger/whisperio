/**
 * The settings that hold API keys: the only ones main routes to the encrypted key store
 * (src/main/secure/keyAccessor.ts). Keep in sync with AppSettings in settingsManager.ts.
 */
export const PROVIDER_KEY_FIELDS = [
  'openaiApiKey',
  'elevenlabsApiKey',
  'anthropicApiKey',
  'replicateApiKey',
  'groqApiKey',
  'deepgramApiKey',
  'assemblyaiApiKey',
  'mistralApiKey',
  'sttApiKey',
  'aiServerKey'
] as const

/**
 * What to save: everything, but of the keys only those that differ from `known` (loaded, or saved last). A key
 * that could not be read was loaded as '', so sending it back with another setting would delete the stored one.
 */
export function withoutUnchangedKeys<T extends object>(payload: T, known: Record<string, string>): Partial<T> {
  const keys: readonly string[] = PROVIDER_KEY_FIELDS
  return Object.fromEntries(Object.entries(payload).filter(([field, value]) => !keys.includes(field) || value !== (known[field] ?? ''))) as Partial<T>
}

export function keysOf(settings: object): Record<string, string> {
  const all = settings as Record<string, unknown>
  return Object.fromEntries(PROVIDER_KEY_FIELDS.filter((f) => typeof all[f] === 'string').map((f) => [f, all[f] as string]))
}
