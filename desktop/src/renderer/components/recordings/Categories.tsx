import { useState, type CSSProperties, type ReactElement } from 'react'
import { MAX_CATEGORY_LABEL, type Category } from '../../../shared/categories'
import { tint, type Theme } from '../../theme'

const dot = (color: string): ReactElement => (
  <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 999, background: color, flexShrink: 0 }} />
)

/** The category of a recording in the list. */
export function CategoryTag({ category, style }: { category: Category; style: CSSProperties }): ReactElement {
  return <span style={{ ...style, display: 'inline-flex', alignItems: 'center', gap: 5 }}>{dot(category.color)}{category.label}</span>
}

/** Above the list: show only one category. Not there while no recording has one. */
export function CategoryFilter({ theme, categories, counts, value, onChange }: {
  theme: Theme
  categories: Category[]
  counts: Record<string, number>
  value: string | null
  onChange: (id: string | null) => void
}): ReactElement | null {
  const used = categories.filter((c) => counts[c.id] > 0 || c.id === value)
  if (used.length === 0) return null
  const chip = (on: boolean): CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 26, padding: '3px 11px', borderRadius: 999, cursor: 'pointer',
    fontSize: 12, fontWeight: 500, fontFamily: 'var(--wsp-font-sans)', color: on ? theme.text : theme.textSecondary,
    background: on ? tint(theme.accent, 15) : 'transparent', border: `1px solid ${on ? theme.accent : theme.border}`
  })
  return (
    <div role="group" aria-label="Show a category" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <button style={chip(value === null)} aria-pressed={value === null} onClick={() => onChange(null)}>All</button>
      {used.map((c) => (
        <button key={c.id} style={chip(value === c.id)} aria-pressed={value === c.id} onClick={() => onChange(value === c.id ? null : c.id)}>
          {dot(c.color)}{c.label} {counts[c.id] ?? 0}
        </button>
      ))}
    </div>
  )
}

const NEW = '+new'

/** In the recording: choose a category, or make a new one. */
export function CategoryPicker({ theme, button, categories, value, onPick, onCreate, onRemove }: {
  theme: Theme
  button: CSSProperties
  categories: Category[]
  value: string | undefined
  /** Empty = none. */
  onPick: (id: string) => void
  onCreate: (label: string) => void
  /** Set when the chosen one is the user's own and can be deleted. */
  onRemove?: () => void
}): ReactElement {
  const [name, setName] = useState<string | null>(null)
  const [sure, setSure] = useState(false)
  const current = categories.find((c) => c.id === value)
  const field: CSSProperties = {
    // Not `background`: that would take away the arrow of the list.
    backgroundColor: theme.inputBg, border: `1px solid ${theme.inputBorder}`, borderRadius: 9, padding: '7px 32px 7px 10px', fontSize: 13,
    color: theme.text, fontFamily: 'var(--wsp-font-sans)'
  }
  const create = (): void => {
    if (name?.trim()) onCreate(name.trim())
    setName(null)
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '14px 0 18px' }}>
      <label htmlFor="recording-category" style={{ fontSize: 13, color: theme.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {current && dot(current.color)}Category
      </label>
      {name === null ? (
        <select
          id="recording-category"
          value={current?.id ?? ''}
          onChange={(e) => {
            setSure(false)
            if (e.target.value === NEW) setName('')
            else onPick(e.target.value)
          }}
          style={field}
        >
          <option value="">None</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          <option value={NEW}>New category…</option>
        </select>
      ) : (
        <>
          <input
            id="recording-category"
            autoFocus
            value={name}
            maxLength={MAX_CATEGORY_LABEL}
            placeholder="Name of the new category"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create()
              if (e.key === 'Escape') { e.stopPropagation(); setName(null) }
            }}
            style={field}
          />
          <button style={button} disabled={!name.trim()} onClick={create}>Add</button>
          <button style={button} onClick={() => setName(null)}>Cancel</button>
        </>
      )}
      {name === null && onRemove && (
        <button
          style={{ ...button, color: theme.danger }}
          onClick={() => { if (sure) onRemove(); setSure(!sure) }}
          title="The recordings in it stay and have no category then"
        >
          {sure ? 'Delete this category everywhere?' : 'Delete category'}
        </button>
      )}
    </div>
  )
}
