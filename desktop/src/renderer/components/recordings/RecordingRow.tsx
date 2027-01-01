import type { ReactElement } from 'react'
import { tint, type Theme } from '../../theme'
import { formatDuration } from '../../formatClock'
import { friendlyError } from '../../../shared/errorText'
import { providerName } from '../../providerNames'
import { formatDate, speakerOrderOf, statusLabel, truncateText, type RecordingEntry } from './recording'
import type { makeStyles } from './styles'
import { CategoryTag } from './Categories'
import type { Category } from '../../../shared/categories'

/** One recording in the list. Its buttons show while the mouse or the keyboard focus is on it. */
export function RecordingRow({
  theme, s, rec, category, statusIcon, hovered, onHover, onOpen, copied, onCopy, working, onReprocess, deleteConfirm, onDelete
}: {
  theme: Theme
  s: ReturnType<typeof makeStyles>
  rec: RecordingEntry
  category: Category | undefined
  statusIcon: (rec: RecordingEntry) => { char: string; color: string }
  hovered: boolean
  onHover: (on: boolean) => void
  onOpen: () => void
  copied: boolean
  onCopy: (text: string) => void
  /** It is being transcribed again. */
  working: boolean
  onReprocess: () => void
  /** Delete was pressed once; the next press deletes. */
  deleteConfirm: boolean
  onDelete: () => void
}): ReactElement {
  const si = statusIcon(rec)
  return (
        <div
          style={{
            ...s.recordingRow,
            cursor: 'pointer',
            borderColor: hovered ? theme.accent : theme.border
          }}
          onClick={onOpen}
          onMouseEnter={() => onHover(true)}
          onMouseLeave={() => onHover(false)}
          // Keyboard focus shows the row's actions just like the mouse does.
          onFocus={() => onHover(true)}
          onBlur={() => onHover(false)}
        >
      {/* Status icon */}
      <div style={{ ...s.statusIcon, color: si.color }} role="img" aria-label={statusLabel(rec)}>
        {si.char}
      </div>

      {/* Content */}
      <button type="button" id={`recording-${rec.id}`} style={s.recordingContent}>
        <span style={s.recordingHeader}>
          <span style={s.recordingDate} title={formatDate(rec.timestamp)}>{formatDate(rec.timestamp).slice(11, 16)}</span>
          <span style={s.recordingMeta}>{formatDuration(rec.duration)}</span>
          {/* The badge below says "Conversation" already. */}
          {!(rec.provider === 'conversation' && rec.segments?.length) && <span style={s.recordingMeta}>{providerName(rec.provider)}</span>}
          {rec.audioRemoved && <span style={s.recordingMeta}>audio removed to save space</span>}
          {category && <CategoryTag category={category} style={s.recordingMeta} />}
          {rec.segments && rec.segments.length > 0 && (
            <span
              style={{
                ...s.recordingMeta,
                color: theme.accent,
                border: `1px solid ${tint(theme.accent, 25)}`,
                borderRadius: 999,
                padding: '1px 8px'
              }}
              data-testid={`conversation-badge-${rec.id}`}
            >
              Conversation · {speakerOrderOf(rec.segments).length} speaker{speakerOrderOf(rec.segments).length !== 1 ? 's' : ''}
            </span>
          )}
        </span>
        <span style={rec.status === 'failed' ? { ...s.recordingText, display: 'block' } : s.recordingText}>
          {working
            ? rec.status === 'pending' ? 'Transcribing…' : 'Transcribing again…'
            : rec.status === 'completed' && rec.transcription
            ? truncateText(rec.transcription)
            : (rec.status === 'failed' || (rec.status === 'completed' && !rec.transcription)) && rec.error
              ? friendlyError(rec.error)
              : rec.status === 'pending'
                ? 'Processing...'
                : 'No transcription'
          }
        </span>
      </button>

      {/* Action buttons (visible on hover and focus) */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          ...s.actionButtons,
          opacity: hovered ? 1 : 0,
          pointerEvents: hovered ? 'auto' : 'none'
        }}
      >
        {rec.status === 'completed' && rec.transcription && (
          <button
            onClick={() => onCopy(rec.transcription!)}
            style={s.actionButton}
            title="Copy transcription"
            aria-label="Copy transcription"
            onMouseEnter={(e) => {
              e.currentTarget.style.background = theme.bgTertiary
              e.currentTarget.style.color = theme.accent
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent'
              e.currentTarget.style.color = theme.textMuted
            }}
          >
            {copied ? (
              <span style={{ fontSize: '12px', color: theme.success }}>{'\u2713'}</span>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
        )}
        {rec.filename && (
          <button
            onClick={onReprocess}
            disabled={working}
            style={s.actionButton}
            title="Transcribe again"
            aria-label="Transcribe again"
            onMouseEnter={(e) => {
              e.currentTarget.style.background = theme.bgTertiary
              e.currentTarget.style.color = theme.accent
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent'
              e.currentTarget.style.color = theme.textMuted
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
          </button>
        )}
        <button
          onClick={onDelete}
          style={deleteConfirm ? { ...s.actionButton, width: 'auto', padding: '0 8px', color: theme.danger, fontSize: '12px', fontWeight: 600 } : s.actionButton}
          title={deleteConfirm ? 'Click again to delete' : 'Delete'}
          aria-label={deleteConfirm ? 'Delete this recording? Press again to confirm' : 'Delete'}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = tint(theme.danger, 15)
            e.currentTarget.style.color = theme.danger
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent'
            e.currentTarget.style.color = theme.textMuted
          }}
        >
          {deleteConfirm ? 'Delete?' : (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
          )}
        </button>
      </div>

      {/* Chevron — opens detail */}
      <span style={{ display: 'flex', flexShrink: 0, color: theme.textMuted }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="9 6 15 12 9 18" />
        </svg>
      </span>
    </div>
  )
}
