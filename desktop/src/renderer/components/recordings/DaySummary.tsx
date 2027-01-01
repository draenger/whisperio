import { useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'

/** Mirrors recordingStore.ts's DayDigest. */
export interface DayDigest { text: string; at: number; by: string; from: string[] }

/** What is going on with the summary of a day, when it is not just there. */
export type DayJob = 'summary' | 'sort'
export type SummaryState =
  | { kind: 'busy'; job: DayJob }
  | { kind: 'ask'; job: DayJob; recipient: string; count: number }
  | { kind: 'error'; message: string }
  /** The sorting is done. */
  | { kind: 'note'; message: string }

/** The summary under the header of a day or a week: the question before the first one, and the text. */
export function DaySummary({ theme, button, period = 'day', digest, newer, state, onRun, onClose, onRemove }: {
  theme: Theme
  button: CSSProperties
  period?: 'day' | 'week'
  digest: DayDigest | undefined
  /** Recordings of that time with a text that the summary does not know. */
  newer: number
  state: SummaryState | undefined
  onRun: (job: DayJob, agreed?: string) => void
  onClose: () => void
  onRemove: () => void
}): ReactElement | null {
  const [copied, setCopied] = useState(false)
  const question = useId()
  const box = useRef<HTMLDivElement>(null)
  if (!digest && !state) return null
  const small: CSSProperties = { ...button, padding: '4px 10px', fontSize: '11px' }
  const row: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }

  const copy = async (): Promise<void> => {
    if (!digest) return
    await navigator.clipboard.writeText(digest.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div
      ref={box}
      tabIndex={-1}
      data-testid={`${period}-summary`}
      style={{
        outline: 'none', display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', borderRadius: '14px',
        background: theme.bgSecondary, border: `1px solid ${theme.border}`, borderLeft: `3px solid ${theme.accent}`
      }}
    >
      {state?.kind === 'ask' && (
        <div
          role="alertdialog"
          aria-label="Who gets the text"
          aria-describedby={question}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <span id={question} style={{ fontSize: 13, lineHeight: 1.5, color: theme.text }}>
            The text of {state.count} recording{state.count !== 1 ? 's' : ''} from this {period} will be sent to <b>{state.recipient}</b>, the AI
            provider from your settings. The audio is not sent. Next time {state.job === 'sort' ? 'sorting' : 'a summary'} does not ask again.
          </span>
          <div style={row}>
            <button style={small} onClick={() => { box.current?.focus(); onRun(state.job, state.recipient) }}>Send to {state.recipient}</button>
            {/* Not on "Send": Enter pressed twice must not count as a yes. */}
            <button autoFocus style={small} onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
      {state?.kind === 'busy' && <span role="status" style={{ fontSize: 13, color: theme.textMuted }}>{state.job === 'sort' ? 'Sorting…' : 'Summarizing…'}</span>}
      {state?.kind === 'note' && (
        <div role="status" style={{ ...row, justifyContent: 'space-between' }}>
          <span style={{ fontSize: 13, color: theme.textSecondary }}>{state.message}</span>
          <button style={small} onClick={onClose}>Close</button>
        </div>
      )}
      {state?.kind === 'error' && (
        <div role="alert" style={{ ...row, justifyContent: 'space-between' }}>
          <span style={{ fontSize: 13, lineHeight: 1.5, color: theme.danger }}>{state.message}</span>
          <button style={small} onClick={onClose}>Close</button>
        </div>
      )}
      {digest && (
        <>
          <div style={{ fontSize: 14, lineHeight: 1.65, color: theme.text, whiteSpace: 'pre-wrap', userSelect: 'text' }}>{digest.text}</div>
          <div style={{ ...row, justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, color: theme.textMuted }}>
              Written by AI ({digest.by}), check before you rely on it.
              {newer > 0 && ` ${newer} newer recording${newer !== 1 ? 's are' : ' is'} not in it.`}
            </span>
            <div style={row}>
              <button style={small} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
              <button style={small} disabled={state?.kind === 'busy'} onClick={() => onRun('summary')}>Summarize again</button>
              <button style={small} onClick={onRemove}>Remove</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
