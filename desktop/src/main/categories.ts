import { randomUUID } from 'crypto'
import { categoryNamed, MAX_CATEGORY_LABEL, MAX_CUSTOM_CATEGORIES, type CustomCategory } from '../shared/categories'
import { clearCategory } from './recordingStore'
import { loadSettings, saveSettings } from './settingsManager'

export const customCategories = (): CustomCategory[] => loadSettings().customCategories

/** The id of the new category, or of the one that has this name already. Null when there cannot be one. */
export function addCategory(label: unknown): string | null {
  if (typeof label !== 'string' || !label.trim()) return null
  const name = label.trim().slice(0, MAX_CATEGORY_LABEL)
  const custom = customCategories()
  const known = categoryNamed(name, custom)
  if (known) return known.id
  if (custom.length >= MAX_CUSTOM_CATEGORIES) return null
  const id = randomUUID()
  saveSettings({ customCategories: [...custom, { id, label: name }] })
  return id
}

/** Only the user's own ones. Its recordings stay and have no category then. */
export async function removeCategory(id: unknown): Promise<void> {
  const custom = customCategories()
  if (typeof id !== 'string' || !custom.some((c) => c.id === id)) return
  await clearCategory(id)
  saveSettings({ customCategories: custom.filter((c) => c.id !== id) })
}
