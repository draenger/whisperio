import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { pageZoom } from '../../ThemeContext'

/** An engine that can transcribe this recording now. `on` = turned on in Providers, `goesTo` null = stays on this computer. */
export interface EngineChoice { id: string; label: string; on: boolean; goesTo: string | null }

/** Space between the menu and the edge of the window. */
const EDGE = 16

/** The arrow next to "Transcribe again": the same again, with an engine the user picks by name. */
export function EngineMenu({ theme, style, disabled, load, onPick }: {
  theme: Theme
  style: CSSProperties
  disabled: boolean
  load: () => Promise<EngineChoice[]>
  onPick: (id: string) => void
}): ReactElement {
  const [engines, setEngines] = useState<EngineChoice[] | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  /** How far the menu starts from the left edge of the button, so that it is inside the window (as in CleanupMenu). */
  const [left, setLeft] = useState(0)
  useLayoutEffect(() => {
    if (!engines || !menu.current || !button.current) return
    const at = button.current.getBoundingClientRect().left / pageZoom()
    const over = at + menu.current.offsetWidth + EDGE - window.innerWidth / pageZoom()
    setLeft(over > 0 ? -Math.min(over, at - EDGE) : 0)
    menu.current.scrollIntoView?.({ block: 'nearest' })
  }, [engines])
  const items = (): HTMLElement[] => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  useEffect(() => { if (engines) (items()[0] ?? menu.current)?.focus() }, [engines])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!engines) return
    if (e.key === 'Escape') {
      e.stopPropagation()
      setEngines(null)
      button.current?.focus()
      return
    }
    const all = items()
    if (all.length === 0) return
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    all[to % all.length].focus()
  }

  return (
    <div
      style={{ position: 'relative', display: 'inline-block' }}
      onKeyDown={onKeyDown}
      onBlur={(e) => { if (engines && !e.currentTarget.contains(e.relatedTarget as Node | null)) setEngines(null) }}
    >
      <button
        ref={button}
        aria-label="Transcribe again with another provider"
        title="Transcribe again with another provider"
        aria-haspopup="menu"
        aria-expanded={engines !== null}
        disabled={disabled}
        onClick={() => {
          if (engines) return setEngines(null)
          void load().catch(() => []).then(setEngines)
        }}
        style={{ ...style, padding: '8px 9px', opacity: disabled ? 0.6 : 1, cursor: disabled ? 'default' : 'pointer' }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {engines && (
        <div
          ref={menu}
          role="menu"
          aria-label="Transcribe again with"
          tabIndex={-1}
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', left, zIndex: 20, width: 260, boxSizing: 'border-box', maxHeight: 260, overflowY: 'auto',
            background: theme.bgSecondary, border: `1px solid ${theme.border}`, borderRadius: 10, boxShadow: 'var(--wsp-e2)',
            padding: 6, display: 'flex', flexDirection: 'column', gap: 2, outline: 'none'
          }}
        >
          {engines.length === 0 && (
            <div style={{ padding: '7px 10px', fontSize: 13, color: theme.textMuted }}>No provider is ready. Add a key in Settings, Providers.</div>
          )}
          {engines.map((e) => (
            <button
              key={e.id}
              role="menuitem"
              onClick={() => { setEngines(null); button.current?.focus(); onPick(e.id) }}
              style={{
                display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', background: 'transparent',
                border: 'none', borderRadius: 6, padding: '7px 10px', fontSize: 13, color: theme.text, cursor: 'pointer', fontFamily: 'inherit'
              }}
            >
              <span>
                <span style={{ display: 'block' }}>{e.label}</span>
                <span style={{ display: 'block', fontSize: 11.5, color: theme.textMuted }}>
                  {e.goesTo ? `The audio goes to ${e.goesTo}` : 'The audio stays on this computer'}
                </span>
              </span>
              {!e.on && <span style={{ color: theme.textMuted, whiteSpace: 'nowrap' }}>turned off</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
