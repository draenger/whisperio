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
  ready, noMicrophone,
  onSetUp,
  theme
}: {
  dictationHotkey: string
  providerChain: string[]
  cleanupEnabled: boolean
  /** False until one provider in the chain has what it needs to transcribe. */
  ready: boolean
  noMicrophone: boolean
  onSetUp: () => void
  theme: Theme
}): ReactElement {
  const keys = (dictationHotkey || 'Ctrl+Shift+Space').split('+')
  const chain = providerChain.length ? providerChain : ['openai']

  const Divider = (): ReactElement => (
    <span style={{ width: '1px', height: '20px', background: theme.border, flexShrink: 0 }} />
  )

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '14px',
      padding: '10px 18px',
      background: theme.bgSecondary,
      borderBottom: `1px solid ${theme.border}`,
      flexShrink: 0,
      overflowX: 'auto'
    }}>
      {/* STATUS */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <MicroLabel theme={theme}>Status</MicroLabel>
        {ready ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: theme.success, boxShadow: `0 0 6px ${theme.success}`, flexShrink: 0 }} />
            <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>Ready</span>
          </span>
        ) : (
          <button
            onClick={onSetUp}
            title={noMicrophone ? 'No microphone found. Open Audio.' : 'No provider can transcribe yet. Open Providers.'}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'none', border: 'none', padding: 0, height: '24px', cursor: 'pointer' }}
          >
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--wsp-warning)', flexShrink: 0 }} />
            <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>{noMicrophone ? 'No microphone' : 'Needs setup'}</span>
          </button>
        )}
      </div>

      <Divider />

      {/* DICTATE */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <MicroLabel theme={theme}>Dictate</MicroLabel>
        <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {keys.map((k, i) => <Keycap key={i} theme={theme}>{k}</Keycap>)}
        </span>
      </div>

      <Divider />

      {/* ENGINE CHAIN */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
        <MicroLabel theme={theme}>Engine Chain</MicroLabel>
        <span style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {chain.map((id, i) => (
            <span key={id} style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              {i > 0 && <span style={{ color: theme.textMuted, fontWeight: 400 }}>→</span>}
              <span style={{ color: i === 0 ? theme.accent : theme.textSecondary }}>{providerName(id)}</span>
            </span>
          ))}
        </span>
      </div>

      <div style={{ flex: 1 }} />

      {/* AI cleanup chip — only when the AI Cleanup panel's toggle is on */}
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
