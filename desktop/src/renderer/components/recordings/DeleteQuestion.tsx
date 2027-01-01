import { useId, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'

/** Asked instead of "Confirm?" when there is something of the user's own writing next to the recordings. */
export function DeleteQuestion({ theme, button, what, pages, onDelete, onCancel }: {
  theme: Theme
  button: CSSProperties
  /** "all 12 recordings" */
  what: string
  /** "your notepad page from this day" */
  pages: string
  onDelete: (notepadToo: boolean) => void
  onCancel: () => void
}): ReactElement {
  const [too, setToo] = useState(false)
  const text = useId()
  return (
    <div
      role="alertdialog"
      aria-label="Delete recordings"
      aria-describedby={text}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}
      style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: 10, border: `1px solid ${theme.danger}`, background: theme.bgSecondary, fontSize: 13, color: theme.text }}
    >
      <span id={text}>This deletes {what}. It cannot be undone. {too ? `It also deletes ${pages}.` : `It keeps ${pages}.`}</span>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={too} onChange={(e) => setToo(e.target.checked)} />
        Also delete {pages}
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={{ ...button, color: theme.bg, background: theme.danger, borderColor: theme.danger }} onClick={() => onDelete(too)}>
          {too ? 'Delete both' : 'Delete recordings'}
        </button>
        <button autoFocus style={button} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
