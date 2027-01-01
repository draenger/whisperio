/** Categories for recordings: six that come with the app, the same as on iPhone, and the user's own. */
export interface Category { id: string; label: string; color: string }
export interface CustomCategory { id: string; label: string }

export const BUILT_IN_CATEGORIES: readonly Category[] = [
  { id: 'work', label: 'Work', color: '#4a8cf7' },
  { id: 'personal', label: 'Personal', color: '#f59e0b' },
  { id: 'ideas', label: 'Ideas', color: '#fbbf24' },
  { id: 'messages', label: 'Messages', color: '#f472b6' },
  { id: 'code', label: 'Code', color: '#a78bfa' },
  { id: 'todo', label: 'To-do', color: '#34d399' }
]
/** For the user's own ones, in the order they were made. Only a dot: the name is always there too. */
const COLORS = ['#22d3ee', '#4a8cf7', '#fbbf24', '#f472b6', '#a78bfa', '#34d399']

export const MAX_CATEGORY_LABEL = 30
export const MAX_CUSTOM_CATEGORIES = 30

export function allCategories(custom: readonly CustomCategory[]): Category[] {
  return [...BUILT_IN_CATEGORIES, ...custom.map((c, i) => ({ ...c, color: COLORS[i % COLORS.length] }))]
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** One that has this name already, whatever the case of the letters. */
export function categoryNamed(label: string, custom: readonly CustomCategory[]): Category | undefined {
  return allCategories(custom).find((c) => same(c.label, label))
}

/** From the settings file, which people edit by hand. */
export function sanitizeCategories(value: unknown): CustomCategory[] {
  if (!Array.isArray(value)) return []
  const out: CustomCategory[] = []
  for (const c of value as { id?: unknown; label?: unknown }[]) {
    if (typeof c?.id !== 'string' || !c.id || typeof c.label !== 'string') continue
    const label = c.label.trim().slice(0, MAX_CATEGORY_LABEL)
    if (!label || allCategories(out).some((o) => o.id === c.id || same(o.label, label))) continue
    out.push({ id: c.id, label })
  }
  return out.slice(0, MAX_CUSTOM_CATEGORIES)
}
