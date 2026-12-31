import type { ReactElement } from 'react'
import type { Theme } from '../../theme'
import { INDEX_UNAVAILABLE_MESSAGE, LOCKED_MESSAGE, LOCKED_TRANSIENT_MESSAGE, RESET_CONFIRM, RESET_TRANSIENT_CONFIRM } from '../settings/privacyState'

/** Shown instead of an empty list when the encrypted history cannot be opened. */
export function LockedHistory({ theme, transient, unavailable, resetConfirm, onTryAgain, onReset }: {
  theme: Theme
  /** The key may come back, so trying again makes sense. */
  transient: boolean
  /** The file itself cannot be read. */
  unavailable: boolean
  /** Reset was pressed once; the next press resets. */
  resetConfirm: boolean
  onTryAgain: () => void
  onReset: () => void
}): ReactElement {
  return (
    <div
      role="alert"
      data-testid="recordings-locked"
      style={{
        margin: '0 14px 10px',
        padding: '10px 12px',
        borderRadius: 8,
        fontSize: 12,
        color: theme.text,
        border: `1px solid ${theme.danger}`
      }}
    >
      <div style={{ fontWeight: 600 }}>{unavailable ? INDEX_UNAVAILABLE_MESSAGE : transient ? LOCKED_TRANSIENT_MESSAGE : LOCKED_MESSAGE}</div>
      {resetConfirm && !unavailable && (
        <div style={{ margin: '4px 0', color: theme.textMuted }}>
          {(transient ? RESET_TRANSIENT_CONFIRM : RESET_CONFIRM).body}
        </div>
      )}
      {(transient || unavailable) && (
        <button
          onClick={onTryAgain}
          style={{
            marginTop: 6,
            marginRight: 8,
            background: 'transparent',
            color: theme.danger,
            border: `1px solid ${theme.danger}`,
            borderRadius: 8,
            padding: '5px 12px',
            cursor: 'pointer'
          }}
        >
          Try again
        </button>
      )}
      {!unavailable && (<button
        onClick={onReset}
        style={{
          marginTop: 6,
          background: resetConfirm ? theme.danger : 'transparent',
          color: resetConfirm ? theme.bg : theme.danger,
          border: `1px solid ${theme.danger}`,
          borderRadius: 8,
          padding: '5px 12px',
          cursor: 'pointer'
        }}
      >
        {resetConfirm ? (transient ? RESET_TRANSIENT_CONFIRM.confirmLabel : 'Confirm reset') : transient ? 'Reset history...' : 'Reset history'}
      </button>)}
    </div>
  )
}
