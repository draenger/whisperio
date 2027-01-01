import { useState, useId, type ReactElement, type ReactNode } from 'react'
import { type Theme } from '../../theme'

export function Keycap({ children, theme }: { children: ReactNode; theme: Theme }): ReactElement {
  return (
    <span style={{
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      fontWeight: 600,
      lineHeight: 1,
      padding: '3px 6px',
      borderRadius: '5px',
      background: theme.bgTertiary,
      border: `1px solid ${theme.border}`,
      boxShadow: `0 1px 0 ${theme.border}`,
      color: theme.textSecondary,
      whiteSpace: 'nowrap'
    }}>{children}</span>
  )
}

/** Renders a "Ctrl+Shift+Space" accelerator as individual keycaps, or a muted
 * "Not set" when empty — ported from docs/design/wz-parts.jsx's Keycaps(). */
export function Keycaps({ combo, theme }: { combo: string; theme: Theme }): ReactElement {
  if (!combo) {
    return (
      <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', color: theme.textMuted }}>
        Not set
      </span>
    )
  }
  return (
    <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
      {combo.split('+').map((k, i) => <Keycap key={i} theme={theme}>{k}</Keycap>)}
    </div>
  )
}

export function CogIcon({ size = 14, color = 'currentColor' }: { size?: number; color?: string }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  )
}

/** Segmented control — ported from docs/design/wz-parts.jsx's Segmented().
 * Exported so feature panels (e.g. CleanupPanel) reuse this instead of a fork. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  theme
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  theme: Theme
}): ReactElement {
  return (
    <div
      style={{
        display: 'inline-flex',
        flexWrap: 'wrap', // with big text in a narrow window the last choice was outside it
        padding: 3,
        gap: 2,
        borderRadius: 10,
        background: theme.bgTertiary,
        border: `1px solid ${theme.border}`
      }}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              fontFamily: 'var(--wsp-font-sans)',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
              border: 'none',
              borderRadius: 8,
              padding: '7px 14px',
              whiteSpace: 'nowrap',
              background: on ? theme.accent : 'transparent',
              color: on ? theme.accentInk : theme.textSecondary,
              transition: 'background .15s, color .15s'
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function ToggleRow({
  label,
  description,
  checked,
  onChange,
  theme
}: {
  label: string
  description: string
  checked: boolean
  onChange: (v: boolean) => void
  theme: Theme
}): ReactElement {
  const id = useId()
  return (
    <label style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '10px 0',
      cursor: 'pointer',
      position: 'relative',
      gap: '12px'
    }}>
      <div style={{ flex: 1 }}>
        <div id={`${id}-label`} style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>{label}</div>
        <div id={`${id}-hint`} style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>{description}</div>
      </div>
      {/* Invisible, not display:none: it has to take keyboard focus and be read out. */}
      <input
        type="checkbox"
        className="wsp-switch"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ position: 'absolute', opacity: 0, width: '1px', height: '1px', pointerEvents: 'none' }}
      />
      <div
        style={{
          width: '40px',
          height: '22px',
          borderRadius: '11px',
          background: checked ? theme.accent : theme.bgTertiary,
          border: `1px solid ${checked ? theme.accent : theme.border}`,
          position: 'relative',
          transition: 'background 0.2s, border-color 0.2s',
          flexShrink: 0,
          boxShadow: checked ? `0 0 8px ${theme.accentGlow}` : 'none'
        }}
      >
        <div
          style={{
            width: '16px',
            height: '16px',
            borderRadius: '50%',
            background: checked ? '#ffffff' : theme.textMuted,
            position: 'absolute',
            top: '2px',
            left: '2px',
            // transform, not left: animates on the compositor without a layout pass per frame.
            transform: checked ? 'translateX(18px)' : 'translateX(0)',
            transition: 'transform 0.2s, background 0.2s'
          }}
        />
      </div>
    </label>
  )
}

/** Card section header: 3×15 accent tick + title, ported from
 * docs/design/wz-parts.jsx's Section(). Exported so feature panels
 * (CleanupPanel, UsagePanel) reuse this instead of a bare
 * `<h2 style={s.cardTitle}>` — keeps every settings card's header visually
 * consistent (General/Providers/Audio/Hotkeys/Updates/Sync/AI Cleanup/Usage). */
export function SectionHeader({
  title,
  right,
  theme,
  s
}: {
  title: string
  right?: ReactNode
  theme: Theme
  s: { cardTitle: React.CSSProperties }
}): ReactElement {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
      <span style={{ width: '3px', height: '15px', borderRadius: '2px', background: theme.accent, flexShrink: 0 }} />
      <h2 style={{ ...s.cardTitle, flex: 1 }}>{title}</h2>
      {right}
    </div>
  )
}

/** A long part of a card that is closed until somebody needs it. What is inside takes no Tab stops while it is closed. */
export function Fold({ title, note, startOpen = false, theme, children }: {
  title: string
  /** What is inside, in a few words. */
  note?: string
  startOpen?: boolean
  theme: Theme
  children: ReactNode
}): ReactElement {
  const [open] = useState(startOpen) // only how it starts; the browser opens and closes it
  return (
    <details open={open}>
      <summary style={{ cursor: 'pointer', padding: '6px 0', fontSize: '13px', fontWeight: 600, color: theme.text }}>
        {title}
        {note && <span style={{ marginLeft: '8px', fontSize: '12px', fontWeight: 400, color: theme.textMuted }}>{note}</span>}
      </summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '6px' }}>{children}</div>
    </details>
  )
}
