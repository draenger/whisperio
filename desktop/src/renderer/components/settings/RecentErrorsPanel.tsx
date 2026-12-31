import { useState, useEffect, type ReactElement } from 'react'
import { type Theme } from '../../theme'
import { providerName } from '../../providerNames'
import { makeStyles } from './styles'
import { SectionHeader } from './controls'

// Bridges errorHandler.ts's in-memory ring buffer (main<->preload already
// wired: `errors:getRecent` + the `errors:new` broadcast behind
// `window.api.errors.onError`) to the Usage tab — previously main/preload-only
// with zero renderer consumer. Derived from the preload API's own return type
// rather than importing WhisperioError directly, same pattern as UpdaterState
// above.
type RecentError = Awaited<ReturnType<Window['api']['errors']['getRecent']>>[number]

const ERROR_LABELS: Record<string, string> = {
  API_KEY_MISSING: 'API key problem',
  QUOTA_EXCEEDED: 'Out of credits',
  RATE_LIMITED: 'Too many requests',
  NETWORK_ERROR: 'No connection',
  TRANSCRIPTION_FAILED: 'Transcription failed'
}

/** Coarse "Xm ago" / "Xh ago" / "Xd ago" relative timestamp — good enough for
 * a short-lived ring buffer of recent errors; no need for Intl.RelativeTimeFormat
 * ceremony here. */
function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

/**
 * "Recent errors" section (Usage tab) — surfaces the same ring buffer
 * RecordingsPanel/notifications already read from, so a bad API key or a
 * flaky provider is visible somewhere other than a transient toast. Loads
 * the backlog once on mount, then stays live via `onError`. Newest first,
 * capped to the same ~50 entries errorHandler.ts keeps.
 */
export function RecentErrorsPanel({ s, theme }: { s: ReturnType<typeof makeStyles>; theme: Theme }): ReactElement {
  const [errors, setErrors] = useState<RecentError[]>([])

  useEffect(() => {
    window.api.errors.getRecent().then(setErrors).catch(() => {})
    const off = window.api.errors.onError((err) => {
      setErrors((prev) => [err, ...prev].slice(0, 50))
    })
    return off
  }, [])

  return (
    <div style={s.card}>
      <SectionHeader title="Recent errors" s={s} theme={theme} />
      {errors.length === 0 ? (
        <span style={s.hint}>No errors yet — provider failures (bad key, rate limit, network) will show up here.</span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {errors.map((err, i) => (
            <div
              key={`${err.timestamp}-${i}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '3px',
                padding: '9px 11px',
                borderRadius: '8px',
                border: `1px solid ${theme.border}`
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>
                  {ERROR_LABELS[err.category] ?? 'Something went wrong'} · {providerName(err.provider)}
                </span>
                <span style={{ fontSize: '11px', color: theme.textMuted, flexShrink: 0 }}>
                  {relativeTime(err.timestamp)}
                </span>
              </div>
              <span style={{ fontSize: '12.5px', color: theme.textMuted }}>{err.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
