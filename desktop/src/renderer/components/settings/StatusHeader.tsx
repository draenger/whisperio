import { type ReactElement, type ReactNode } from 'react'
import { type Theme, tint } from '../../theme'
import { providerName } from '../../providerNames'
import { Keycap } from './controls'

function MicroLabel({ children, theme }: { children: ReactNode; theme: Theme }): ReactElement {
  return (
    <span style={{
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      fontWeight: 600,
      letterSpacing: '0.16em',
      textTransform: 'uppercase',
      color: theme.textMuted,
      flexShrink: 0
    }}>{children}</span>
  )
}

/** Compact status strip mounted directly under the title bar. Reads from live settings state. */
export function StatusHeader({
  dictationHotkey,
  providerChain,
  cleanupEnabled,
  problem,
  onFix,
  theme
}: {
  /** Null when no hotkey works. */
  dictationHotkey: string | null
  /** The ones that can be used: turned on, and with a key. */
  providerChain: string[]
  cleanupEnabled: boolean
  /** What stands in the way of the next dictation; null = ready. */
  problem: { label: string; detail: string } | null
  onFix: () => void
  theme: Theme
}): ReactElement {
  const keys = dictationHotkey?.split('+') ?? []

  const Divider = (): ReactElement => (
    <span style={{ width: '1px', height: '20px', background: theme.border, flexShrink: 0 }} />
  )

  return (
    <div style={{
      display: 'flex',
      flexWrap: 'wrap', // with big text in a narrow window
      alignItems: 'center',
      gap: '6px 14px',
      padding: '10px 18px',
      background: theme.bgSecondary,
      borderBottom: `1px solid ${theme.border}`,
      flexShrink: 0,
      overflow: 'hidden'
    }}>
      {/* STATUS */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <MicroLabel theme={theme}>Status</MicroLabel>
        {!problem ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px', height: '24px' }}>
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: theme.success, boxShadow: `0 0 6px ${theme.success}`, flexShrink: 0 }} />
            <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>Ready</span>
          </span>
        ) : (
          <button
            onClick={onFix}
            title={problem.detail}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'none', border: 'none', padding: 0, height: '24px', cursor: 'pointer' }}
          >
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--wsp-warning)', flexShrink: 0 }} />
            <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>{problem.label}</span>
          </button>
        )}
      </div>

      <Divider />

      {/* DICTATE */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <MicroLabel theme={theme}>Dictate</MicroLabel>
        <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {keys.length === 0 && <span style={{ fontSize: '12px', color: theme.textMuted }}>None</span>}
          {keys.map((k, i) => <Keycap key={i} theme={theme}>{k}</Keycap>)}
        </span>
      </div>

      <Divider />

      {/* PROVIDER CHAIN — the one part that may shorten when the window is narrow */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 140px', minWidth: 0 }}>
        <MicroLabel theme={theme}>Provider</MicroLabel>
        <span
          title={providerChain.map(providerName).join(' → ') || undefined}
          style={{ fontSize: '12px', fontWeight: 600, color: theme.textSecondary, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {providerChain.length === 0
            ? <span style={{ color: theme.textMuted }}>None</span>
            : <span style={{ color: theme.accent }}>{providerName(providerChain[0])}</span>}
          {providerChain.slice(1).map((id) => ` → ${providerName(id)}`)}
        </span>
      </div>

      {/* AI cleanup chip — only when every dictation really is cleaned up */}
      {cleanupEnabled && (
        <span style={{
          display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0,
          padding: '4px 10px', borderRadius: '999px',
          background: tint(theme.accent, 8),
          border: `1px solid ${tint(theme.accent, 25)}`,
          color: theme.accent,
          fontSize: '11px', fontWeight: 600, whiteSpace: 'nowrap'
        }}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
          </svg>
          AI cleanup
        </span>
      )}
    </div>
  )
}
