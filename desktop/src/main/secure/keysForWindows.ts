import type { AppSettings } from '../settingsManager'
import { PROVIDER_KEY_FIELDS } from '../../shared/providerKeyFields'
import { isSavedKey, savedField, savedKey } from '../../shared/savedKey'

/** The settings as a window gets them: every API key is replaced by how it ends (shared/savedKey.ts). */
export function withoutKeys<T extends object>(settings: T): T {
  const all = settings as Record<string, unknown>
  const hidden = PROVIDER_KEY_FIELDS.filter((f) => typeof all[f] === 'string').map((f) => [f, savedKey(f, all[f] as string)])
  return { ...settings, ...Object.fromEntries(hidden) }
}

/** The key behind what a window sent for `field`. What was typed there is the key itself; a stored one counts only in its own field. */
export function keyFromWindow(value: unknown, field: string, stored: () => AppSettings): string {
  if (typeof value !== 'string') return ''
  if (!isSavedKey(value)) return value
  return savedField(value) === field ? String(stored()[field as keyof AppSettings] ?? '') : ''
}

/** The same for the keys of the speech providers, by provider id. */
export function keysFromWindow(keys: unknown, stored: () => AppSettings): Record<string, string> {
  if (!keys || typeof keys !== 'object') return {}
  let read: AppSettings | null = null
  const once = (): AppSettings => (read ??= stored())
  return Object.fromEntries(Object.entries(keys).map(([id, value]) => [id, keyFromWindow(value, `${id}ApiKey`, once)]))
}

/**
 * What a window wants to save. A stored key that comes back is not changed. The only one that may go into another field
 * is the OpenAI key, for the person's own AI server: there is a button for that (CleanupPanel).
 */
export function settingsFromWindow<T extends object>(incoming: T, stored: () => AppSettings): T {
  const settings = { ...incoming } as Record<string, unknown>
  for (const field of PROVIDER_KEY_FIELDS) {
    const value = settings[field]
    if (!isSavedKey(value)) continue
    const key = field === 'aiServerKey' && savedField(value) === 'openaiApiKey' ? stored().openaiApiKey : ''
    if (key) settings[field] = key
    else delete settings[field]
  }
  return settings as T
}
