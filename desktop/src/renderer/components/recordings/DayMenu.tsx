import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react'
import { tint, type Theme } from '../../theme'

export interface DayAction {
  label: string
  title: string
  disabled?: boolean
  /** Red, but only under the mouse or with the focus on it. */
  danger?: boolean
  /** It was pressed once and waits for the second press, so the menu stays open. */
  confirming?: boolean
  onPick: () => void
}

/** What can be done with a whole day, apart from the summary next to it. */
export function DayMenu({ id, theme, button, day, saved, actions }: {
  id: string
  theme: Theme
  button: CSSProperties
  /** "Today" */
  day: string
  /** The day was just saved to a file. */
  saved: boolean
  actions: DayAction[]
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [lit, setLit] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const items = (): HTMLElement[] => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])]
  useEffect(() => { if (open) items()[0]?.focus() }, [open])

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!open) return
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined || all.length === 0) return
    e.preventDefault()
    e.stopPropagation() // the list would go to another recording
    all[to % all.length].focus()
  }

  return (
    <div
      style={{ position: 'relative' }}
      onKeyDown={onKeyDown}
      onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }}
    >
      <button
        ref={trigger}
        id={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${saved ? 'Saved' : 'More'}, ${day}`}
        onClick={() => setOpen(!open)}
        style={button}
      >
        {saved ? 'Saved' : 'More'}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={day}
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 20, minWidth: 170, background: theme.bgSecondary, border: `1px solid ${theme.border}`,
            borderRadius: 10, boxShadow: 'var(--wsp-e2)', padding: 6, display: 'flex', flexDirection: 'column', gap: 2
          }}
        >
          {actions.map((a) => (
            <button
              key={a.title}
              role="menuitem"
              title={a.title}
              disabled={a.disabled}
              onMouseEnter={() => setLit(a.title)}
              onMouseLeave={() => setLit(null)}
              onClick={() => {
                a.onPick()
                if (a.danger && !a.confirming) return
                setOpen(false)
                trigger.current?.focus()
              }}
              style={{
                width: '100%', textAlign: 'left', border: 'none', borderRadius: 6, padding: '7px 10px', fontSize: 13, cursor: a.disabled ? 'default' : 'pointer',
                fontFamily: 'inherit', opacity: a.disabled ? 0.5 : 1,
                background: a.confirming ? theme.danger : lit !== a.title ? 'transparent' : a.danger ? tint(theme.danger, 15) : theme.bgTertiary,
                color: a.confirming ? theme.bg : a.danger && lit === a.title ? theme.danger : theme.text
              }}
            >
              {a.confirming ? 'Confirm?' : a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
