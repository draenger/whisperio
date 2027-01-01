import type { CSSProperties, ReactElement } from 'react'
import type { Theme } from '../../theme'
import { daysIn, dayKey, mondayOf, weekKey } from '../../../shared/week'
import { changedSince, DaySummary, type DayDigest, type SummaryState } from './DaySummary'
import type { RecordingEntry } from './recording'
import { TYPING_WPM, weekStats } from './weekStats'

const many = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`

/** One week: numbers counted here, and a summary by the AI provider when the user asks for it. */
export function WeekRecap({ theme, button, recordings, monday, onMove, aiOn, digest, state, onRun, onClose, onRemove }: {
  theme: Theme
  button: CSSProperties
  recordings: readonly RecordingEntry[]
  monday: Date
  /** -1 = the week before, 1 = the next one. */
  onMove: (weeks: -1 | 1) => void
  aiOn: boolean
  digest: DayDigest | undefined
  state: SummaryState | undefined
  onRun: (agreed?: string) => void
  onClose: () => void
  onRemove: () => void
}): ReactElement {
  const key = weekKey(monday)
  const days = daysIn(key)!
  const stats = weekStats(recordings, days)
  const current = dayKey(monday) === dayKey(mondayOf(new Date()))
  const small: CSSProperties = { ...button, padding: '4px 10px', fontSize: '11px' }
  const inWeek = recordings.filter((r) => r.status === 'completed' && r.transcription?.trim() && days.includes(dayKey(new Date(r.timestamp))))
  const date = (day: string): string => new Date(`${day}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  const minutes = Math.round(stats.minutes)
  return (
    <section
      aria-labelledby="week-title"
      data-testid="week-recap"
      style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', borderRadius: '14px', background: theme.bgSecondary, border: `1px solid ${theme.border}` }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 id="week-title" aria-live="polite" style={{ flex: 1, margin: 0, fontSize: 14, fontWeight: 600, color: theme.text }}>
          {current ? 'This week' : 'Week'}{' '}
          <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 500, color: theme.textMuted }}>{date(days[0])} to {date(days[6])}</span>
        </h2>
        <button style={small} onClick={() => onMove(-1)}>Previous week</button>
        <button style={{ ...small, opacity: current ? 0.5 : 1 }} disabled={current} onClick={() => onMove(1)}>Next week</button>
      </div>
      {stats.recordings === 0 ? (
        <span style={{ fontSize: 13, color: theme.textMuted }}>No text was dictated in this week.</span>
      ) : (
        <span style={{ fontSize: 13, lineHeight: 1.6, color: theme.textSecondary }}>
          <b style={{ color: theme.text }}>{many(stats.words, 'word')}</b> in {many(stats.recordings, 'recording')}, {minutes < 1 ? 'less than a minute' : many(minutes, 'minute')} of speech.
          {stats.saved > 0 && ` Typing that at ${TYPING_WPM} words a minute takes about ${many(stats.saved, 'minute')} longer.`}
          {current && stats.streak > 1 && ` You have dictated ${stats.streak} days in a row.`}
        </span>
      )}
      {aiOn && stats.recordings > 0 && !digest && (
        <button id={`summarize-${key}`} style={{ ...small, alignSelf: 'flex-start' }} disabled={state?.kind === 'busy'} onClick={() => onRun()} title="A short summary of this week by your AI provider">
          Summarize week
        </button>
      )}
      <DaySummary
        theme={theme}
        button={button}
        period="week"
        digest={digest}
        changed={changedSince(digest, recordings)}
        newer={digest ? inWeek.filter((r) => !digest.from.includes(r.id)).length : 0}
        state={state}
        onRun={(_job, agreed) => onRun(agreed)}
        onClose={onClose}
        onRemove={onRemove}
      />
    </section>
  )
}
