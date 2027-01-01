import { useState, useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { pageZoom } from '../../ThemeContext'
import type { CleanupMode, CleanupTemplate, CleanupRequestOptions } from './recording'

/** Space between the menu and the edge of the window. */
const EDGE = 16

/**
 * "Clean up" trigger + menu: plain full/light cleanup, the user's format-to-X
 * templates (settings.cleanupTemplates), and a one-off custom instruction.
 * Self-contained (no portal/positioning library) — a simple absolutely-
 * positioned panel anchored to the trigger button, matching the rest of this
 * file's "plain inline React, no extra deps" style.
 */
export function CleanupMenu({
  theme, ghostBtn, busy, enabled, mode, templates, onSelect, onCancel
}: {
  theme: Theme
  ghostBtn: CSSProperties
  busy: boolean
  /** Mirrors CleanupPanel.tsx's "Enable AI cleanup" toggle (settings.cleanupEnabled)
   * — when off, the trigger is disabled rather than hidden, so the action stays
   * discoverable with a tooltip pointing at the settings toggle. */
  enabled: boolean
  mode: CleanupMode
  templates: CleanupTemplate[]
  onSelect: (options: CleanupRequestOptions) => void
  onCancel: () => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [customText, setCustomText] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const items = (): HTMLElement[] => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  useEffect(() => { if (open) items()[0]?.focus() }, [open])
  /** How far the menu starts from the left edge of the button, so that it ends inside the window. */
  const [left, setLeft] = useState(0)
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!open || !menu || !triggerRef.current) return
    const at = triggerRef.current.getBoundingClientRect().left / pageZoom()
    const over = at + menu.offsetWidth + EDGE - window.innerWidth / pageZoom()
    setLeft(over > 0 ? -Math.min(over, at - EDGE) : 0)
    menu.scrollIntoView?.({ block: 'nearest' })
  }, [open, customOpen])
  const walk = (e: React.KeyboardEvent): void => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return // typing the custom instruction
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    all[to % all.length].focus()
  }
  const defaultMode: 'light' | 'full' = mode === 'off' ? 'full' : mode

  const closeMenu = (): void => {
    setOpen(false)
    setCustomOpen(false)
    setCustomText('')
  }

  const menuItemStyle: CSSProperties = {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    background: 'transparent',
    border: 'none',
    borderRadius: 6,
    padding: '7px 10px',
    fontSize: 13,
    color: theme.text,
    cursor: 'pointer',
    fontFamily: 'inherit'
  }

  return (
    <div
      style={{ position: 'relative', display: 'inline-block' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        closeMenu()
        triggerRef.current?.focus()
      }}
    >
      <button
        ref={triggerRef}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { if (enabled) setOpen((v) => !v) }}
        disabled={busy || !enabled}
        title={enabled ? undefined : 'Enable AI cleanup in Settings to use this.'}
        style={{ ...ghostBtn, opacity: busy || !enabled ? 0.6 : 1, cursor: busy || !enabled ? 'default' : 'pointer' }}
        onMouseEnter={(e) => { if (!busy && enabled) { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text } }}
        onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v4M12 17v4M5 5l2.5 2.5M16.5 16.5L19 19M3 12h4M17 12h4M5 19l2.5-2.5M16.5 7.5L19 5" /></svg>
        {busy ? 'Cleaning up…' : 'Clean up'}
      </button>
      {busy && <button onClick={onCancel} aria-label="Cancel the cleanup" style={{ ...ghostBtn, marginLeft: 8 }}>Cancel</button>}

      {open && !busy && enabled && (
        <div
          ref={menuRef}
          data-testid="cleanup-menu"
          role={customOpen ? 'group' : 'menu'}
          aria-label="Clean up"
          onKeyDown={walk}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left,
            zIndex: 20,
            width: 240,
            boxSizing: 'border-box',
            maxHeight: 320,
            overflowY: 'auto',
            overflowWrap: 'anywhere',
            background: theme.bgSecondary,
            border: `1px solid ${theme.border}`,
            borderRadius: 10,
            // Dropdown elevation from the shared token (was a hardcoded rgba
            // shadow) — --wsp-e2 is the popover/menu elevation tier.
            boxShadow: 'var(--wsp-e2)',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 2
          }}
        >
          <button
            role="menuitem"
            style={menuItemStyle}
            onClick={() => {
              closeMenu()
              onSelect({ mode: defaultMode })
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = theme.bgTertiary)}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            Clean up ({defaultMode})
          </button>

          {templates.map((t) => (
            <button
              key={t.id}
              role="menuitem"
              style={menuItemStyle}
              onClick={() => {
                closeMenu()
                onSelect({ templateId: t.id })
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = theme.bgTertiary)}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              {t.name || 'Style without a name'}
            </button>
          ))}

          {!customOpen ? (
            <button
              role="menuitem"
              style={menuItemStyle}
              onClick={() => setCustomOpen(true)}
              onMouseEnter={(e) => (e.currentTarget.style.background = theme.bgTertiary)}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              Custom instruction…
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 4px 2px' }}>
              <textarea
                autoFocus
                aria-label="Custom instruction"
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                placeholder="e.g. Summarize in two sentences"
                rows={2}
                style={{
                  fontSize: 13,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: `1px solid ${theme.inputBorder}`,
                  background: theme.inputBg,
                  color: theme.text,
                  fontFamily: 'inherit',
                  resize: 'vertical'
                }}
              />
              <button
                disabled={!customText.trim()}
                onClick={() => {
                  const instruction = customText.trim()
                  closeMenu()
                  onSelect({ customInstruction: instruction })
                }}
                style={{
                  alignSelf: 'flex-end',
                  background: theme.accent,
                  color: theme.accentInk,
                  border: 'none',
                  borderRadius: 6,
                  padding: '5px 12px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: customText.trim() ? 'pointer' : 'default',
                  opacity: customText.trim() ? 1 : 0.5,
                  fontFamily: 'inherit'
                }}
              >
                Apply
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* --- Styles --- */
