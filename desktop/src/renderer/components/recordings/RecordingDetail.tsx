import { useState, useEffect, useRef, type ReactElement } from 'react'
import { tint, type Theme } from '../../theme'
import { formatClock, formatDuration } from '../../formatClock'
import { audioTrailText } from '../../../shared/audioTrail'
import { friendlyError, needsProviderSettings } from '../../../shared/errorText'
import { providerName } from '../../providerNames'
import { type RecordingEntry, type CleanupMode, type CleanupTemplate, type CleanupRequestOptions, type CleanupUIResult, STATUS_LABELS, mimeFromName } from './recording'
import { ConversationSegments } from './ConversationSegments'
import { CleanupMenu } from './CleanupMenu'
import { EngineMenu } from './EngineMenu'
import { NoteText } from './NoteText'
import { CategoryPicker } from './Categories'
import type { Category } from '../../../shared/categories'
import { makeStyles } from './styles'

export function RecordingDetail({
  theme,
  s,
  rec,
  onBack,
  onCopy,
  copied,
  onDeleteAudio,
  onEditText,
  categories,
  onCategory,
  onNewCategory,
  onRemoveCategory,
  onSaveToFile,
  savedToFile,
  onReprocess,
  onReprocessWith,
  reprocessing,
  onDelete,
  deleteConfirm,
  formatDate,
  formatSize,
  statusIcon,
  cleanupEnabled,
  cleanupMode,
  cleanupTemplates,
  cleanupBusy,
  cleanupResult,
  cleanupHint,
  cleanedCopied,
  onCleanup, onCancelCleanup,
  onCopyCleaned
}: {
  theme: Theme
  s: ReturnType<typeof makeStyles>
  rec: RecordingEntry
  onBack: () => void
  onCopy: () => void
  copied: boolean
  onDeleteAudio: () => void
  /** False when it was not saved. */
  onEditText: (text: string, base: string, turn?: number) => Promise<boolean>
  categories: Category[]
  onCategory: (id: string) => void
  onNewCategory: (label: string) => void
  onRemoveCategory?: () => void
  onSaveToFile: () => void
  /** It was saved a moment ago. */
  savedToFile: boolean
  onReprocess: () => void
  onReprocessWith: (engine: string) => void
  reprocessing: boolean
  onDelete: () => void
  /** Delete was pressed once; the next press deletes. */
  deleteConfirm: boolean
  formatDate: (t: number) => string
  formatSize: (b: number) => string
  statusIcon: (status: string) => { char: string; color: string }
  cleanupEnabled: boolean
  cleanupMode: CleanupMode
  cleanupTemplates: CleanupTemplate[]
  cleanupBusy: boolean
  cleanupResult: CleanupUIResult | null
  cleanupHint?: string
  cleanedCopied: boolean
  onCleanup: (options: CleanupRequestOptions) => void
  onCancelCleanup: () => void
  onCopyCleaned: () => void
}): ReactElement {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [audioGone, setAudioGone] = useState(!rec.filename)
  const [audioConfirm, setAudioConfirm] = useState(false)
  /** Transcribing again would replace what the user wrote: what to do once they say yes. */
  const [replace, setReplace] = useState<{ go: () => void } | null>(null)
  /** How many texts have something typed in them that is not saved yet. */
  const typing = useRef(0)
  const onTyping = (by: 1 | -1): void => { typing.current += by }
  const askFirst = (go: () => void): void => { if (typing.current === 0 && rec.originalText === undefined && !rec.segments?.some((t) => t.originalText !== undefined)) go(); else setReplace({ go }) }
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const failed = rec.status === 'failed'
  const si = statusIcon(rec.status)

  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    window.api.recordings.getAudio(rec.id).then((buf) => {
      if (cancelled) return
      setAudioGone(!buf)
      if (!buf) setAudioUrl(null)
      if (!buf) return
      const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf as ArrayBuffer)
      const blob = new Blob([bytes as BlobPart], { type: mimeFromName(rec.filename) })
      url = URL.createObjectURL(blob)
      setAudioUrl(url)
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [rec.id, rec.filename])

  const togglePlay = (): void => {
    const a = audioRef.current
    if (!a) return
    if (a.paused) {
      a.play()
      setPlaying(true)
    } else {
      a.pause()
      setPlaying(false)
    }
  }

  const progress = rec.duration > 0 ? Math.min(1, current / rec.duration) : 0

  const ghostBtn: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    background: 'none',
    border: `1px solid ${theme.border}`,
    borderRadius: 9,
    padding: '8px 13px',
    fontSize: 13,
    fontWeight: 500,
    color: theme.textSecondary,
    cursor: 'pointer',
    fontFamily: 'var(--wsp-font-sans)',
    transition: 'border-color .15s, color .15s, background .15s'
  }
  const meta: Array<[string, string]> = [
    ['Duration', formatDuration(rec.duration)],
    ['Provider', providerName(rec.provider)],
    ['Size', formatSize(rec.size)],
    ['Audio', audioTrailText(rec.audioWentTo, providerName)]
  ]

  // The list and its focused row are gone: start here, and let Escape go back from anywhere.
  const backRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { backRef.current?.focus({ preventScroll: true }) }, [rec.id])
  const back = useRef(onBack)
  back.current = onBack
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
      if (e.key === 'Escape' && !e.defaultPrevented && !typing) back.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div style={s.detailShell}>
      <button
        ref={backRef}
        onClick={onBack}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: theme.textSecondary,
          fontFamily: 'var(--wsp-font-sans)',
          fontSize: 13,
          fontWeight: 500,
          padding: 0,
          minHeight: 24,
          marginBottom: 14
        }}
        onMouseEnter={(e) => (e.currentTarget.style.color = theme.text)}
        onMouseLeave={(e) => (e.currentTarget.style.color = theme.textSecondary)}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </svg>
        Recordings
      </button>

      <div style={s.detailHeader}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <div style={{
            width: '34px',
            height: '34px',
            borderRadius: '10px',
            background: tint(si.color, 9),
            border: `1px solid ${tint(si.color, 19)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: si.color,
            flexShrink: 0
          }}>
            <span style={{ fontSize: 15, fontWeight: 700 }}>{si.char}</span>
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={s.detailKicker}>Recording detail</div>
            <h2 style={s.detailTitle}>{formatDate(rec.timestamp)}</h2>
          </div>
        </div>
        <span style={{
          ...s.metaPill,
          background: tint(si.color, 7),
          borderColor: tint(si.color, 19),
          color: si.color
        }}>
          {STATUS_LABELS[rec.status]}
        </span>
      </div>

      <div style={s.detailMetaGrid}>
        {meta.map(([k, v]) => (
          <div key={k} style={s.detailMetaItem}>
            <div style={s.detailMetaKey}>{k}</div>
            <div style={s.detailMetaValue}>{v}</div>
          </div>
        ))}
      </div>

      <CategoryPicker
        key={rec.id}
        theme={theme}
        button={ghostBtn}
        categories={categories}
        value={rec.category}
        onPick={onCategory}
        onCreate={onNewCategory}
        onRemove={onRemoveCategory}
      />

      {audioGone && (
        <div style={{ ...s.playerCard, fontSize: 13, color: theme.textMuted }}>{rec.filename ? 'The audio file is not on this computer, so it cannot be played or transcribed again.' : rec.audioRemoved ? 'The audio was removed to save space. The text stays, but it cannot be played or transcribed again.' : 'Only the text was kept. There is no audio to play or to transcribe again.'}</div>
      )}
      {!failed && !audioGone && (
        <div style={s.playerCard}>
          <button
            onClick={togglePlay}
            disabled={!audioUrl}
            aria-label={playing ? 'Pause' : 'Play'}
            title={audioUrl ? undefined : 'No audio saved for this recording'}
            style={{ ...s.playButton, opacity: audioUrl ? 1 : 0.5, cursor: audioUrl ? 'pointer' : 'default' }}
          >
            {playing ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M6 4l14 8-14 8z" /></svg>
            )}
          </button>
          <div style={s.progressTrack}>
            <div style={{ width: `${progress * 100}%`, height: '100%', background: theme.accent }} />
          </div>
          <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: 12, color: theme.textMuted, flexShrink: 0 }}>
            {formatClock(current)} / {formatDuration(rec.duration)}
          </span>
          {audioUrl && (
            <audio
              ref={audioRef}
              src={audioUrl}
              onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
              onEnded={() => {
                setPlaying(false)
                setCurrent(0)
              }}
              style={{ display: 'none' }}
            />
          )}
        </div>
      )}

      <div style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: 10.5, letterSpacing: '.16em', textTransform: 'uppercase', color: theme.textMuted, margin: failed ? '24px 0 10px' : '6px 0 10px' }}>
        {failed ? 'What happened' : rec.segments && rec.segments.length > 0 ? 'What They Said' : 'Transcription'}
      </div>
      {!failed && rec.segments && rec.segments.length > 0 ? (
        <ConversationSegments key={rec.id} theme={theme} button={ghostBtn} rec={rec} onTyping={onTyping} onSave={onEditText} />
      ) : rec.status === 'completed' && rec.transcription ? (
        <NoteText key={rec.id} theme={theme} button={ghostBtn} text={rec.transcription} originalText={rec.originalText} onTyping={onTyping} onSave={onEditText} />
      ) : (
        <div style={{ fontSize: 14.5, color: failed ? theme.danger : !rec.transcription && rec.error ? theme.textMuted : theme.text, lineHeight: 1.75, whiteSpace: 'pre-wrap' }}>
          {failed ? friendlyError(rec.error || 'Transcription failed.') : rec.transcription || rec.error || 'No transcription available.'}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 26, flexWrap: 'wrap' }}>
        {!failed && rec.transcription && (
          <button
            onClick={onCopy}
            style={ghostBtn}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
          >
            {copied ? (
              <span style={{ color: theme.success }}>{'✓'} Copied</span>
            ) : (
              <>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                Copy
              </>
            )}
          </button>
        )}
        {!failed && rec.transcription && (
          <button
            onClick={onSaveToFile}
            style={ghostBtn}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
          >
            {savedToFile ? (
              <span style={{ color: theme.success }}>{'✓'} Saved</span>
            ) : (
              <>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                Save to file
              </>
            )}
          </button>
        )}
        <button
          onClick={() => askFirst(onReprocess)}
          disabled={reprocessing || audioGone}
          aria-busy={reprocessing}
          style={reprocessing || audioGone ? { ...ghostBtn, opacity: 0.6, cursor: 'default' } : ghostBtn}
          onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text }}
          onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
          {reprocessing ? 'Transcribing…' : 'Transcribe again'}
        </button>
        <EngineMenu
          theme={theme}
          style={ghostBtn}
          disabled={reprocessing || audioGone}
          load={() => window.api.recordings.engines(rec.id)}
          onPick={(engine) => askFirst(() => onReprocessWith(engine))}
        />
        {failed && needsProviderSettings(rec.error ?? '') && (
          <button onClick={() => window.api.settings.openTab('providers')} style={ghostBtn}>Open Providers</button>
        )}
        {!failed && rec.transcription && (
          <CleanupMenu
            theme={theme}
            ghostBtn={ghostBtn}
            busy={cleanupBusy}
            enabled={cleanupEnabled}
            mode={cleanupMode}
            templates={cleanupTemplates}
            onSelect={onCleanup}
            onCancel={onCancelCleanup}
          />
        )}
        {rec.status === 'completed' && rec.transcription && !audioGone && (
          <button
            onClick={() => { if (audioConfirm) onDeleteAudio(); setAudioConfirm(!audioConfirm) }}
            onBlur={() => setAudioConfirm(false)}
            disabled={reprocessing}
            style={{ ...ghostBtn, color: theme.danger }}
          >
            {audioConfirm ? 'Delete the audio for good?' : 'Delete audio, keep text'}
          </button>
        )}
        <button
          onClick={onDelete}
          style={{ ...ghostBtn, color: theme.danger }}
          onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.danger; e.currentTarget.style.background = tint(theme.danger, 8) }}
          onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.background = 'none' }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
          {deleteConfirm ? 'Delete for good?' : 'Delete'}
        </button>
      </div>

      {replace && (
        <div
          role="alertdialog"
          aria-label="Replace your text"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setReplace(null) } }}
          style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 13, color: theme.text }}
        >
          You changed this text. Transcribing again replaces your version for good.
          <button style={{ ...ghostBtn, color: theme.danger }} onClick={() => { setReplace(null); replace.go() }}>Replace my version</button>
          <button autoFocus style={ghostBtn} onClick={() => setReplace(null)}>Keep it</button>
        </div>
      )}

      {!failed && rec.transcription && (cleanupResult || cleanupHint || cleanupBusy) && (
        <div
          style={{
            marginTop: 16,
            padding: '12px 14px',
            borderRadius: 12,
            border: `1px solid ${theme.border}`,
            background: theme.bgSecondary,
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}
          data-testid="cleanup-result"
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: 10.5, letterSpacing: '.16em', textTransform: 'uppercase', color: theme.textMuted }}>
              {cleanupBusy ? 'Cleaning up…' : cleanupResult ? `Cleaned (${cleanupResult.cleanedWith})` : 'Clean up'}
            </span>
            {cleanupResult && cleanupResult.ok && (
              <button
                onClick={onCopyCleaned}
                style={{ ...ghostBtn, padding: '4px 10px', fontSize: 12 }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
              >
                {cleanedCopied ? (
                  <span style={{ color: theme.success }}>{'✓'} Copied</span>
                ) : (
                  'Copy'
                )}
              </button>
            )}
          </div>
          {cleanupResult && cleanupResult.ok && (
            <div style={{ fontSize: 14, color: theme.text, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
              {cleanupResult.text}
            </div>
          )}
          {cleanupResult?.ok && rec.editedAt !== undefined && !((rec.cleanedAt ?? 0) > rec.editedAt) && (
            <span style={{ fontSize: 11.5, color: theme.textMuted, lineHeight: 1.4 }}>Made before you changed the text.</span>
          )}
          {cleanupHint && (
            <span style={{ fontSize: 11.5, color: theme.textMuted, fontStyle: 'italic', lineHeight: 1.4 }} data-testid="cleanup-hint">
              {cleanupHint}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
