import { useState, useEffect, useCallback, useRef, useSyncExternalStore, Fragment, type CSSProperties, type ReactElement } from 'react'
import { isIndexUnavailable as isIndexUnavailableError, HISTORY_UNREADABLE_MESSAGE } from '../../recordings/historyError'
import { useTheme } from '../../ThemeContext'
import { TitleBar } from '../common/TitleBar'
import { TranscriptSearch } from './TranscriptSearch'
import { tint, type Theme } from '../../theme'
import { formatClock, formatDuration } from '../../formatClock'
import { friendlyError, needsProviderSettings } from '../../../shared/errorText'
import { planAudioFormats } from '../../audio/formatPlan'
import { webmToWav } from '../../audio/webmToWav'
import { providerName } from '../../providerNames'
import { INDEX_UNAVAILABLE_MESSAGE, isIndexUnavailable as isIndexUnavailableStatus, LOCKED_MESSAGE, LOCKED_TRANSIENT_MESSAGE, RESET_TRANSIENT_CONFIRM, TRY_AGAIN_STILL_LOCKED, isTransientLock, RESET_CONFIRM, RESET_FAILED_MESSAGE, shouldShowLockedNotice, undeletedMessage } from '../settings/privacyState'

// Group-conversation mode (multi-speaker transcription) — mirrors
// src/main/dictation/conversation.ts's SpeakerSegment exactly. See that
// module's doc comment for the folding semantics that produced these.
interface SpeakerSegment {
  speaker: string
  start: number
  end: number
  text: string
}

interface RecordingEntry {
  id: string
  filename: string
  filepath: string
  timestamp: number
  duration: number
  status: 'completed' | 'failed' | 'pending'
  provider: string
  transcription?: string
  error?: string
  size: number
  // ROUGH-FIRST on-demand cleanup result (v1.4 PR2) — additive, absent on
  // recordings that were never run through "Clean up". See recordingStore.ts.
  cleanedText?: string
  cleanedWith?: string
  // Group-conversation mode — additive, absent on plain recordings. See
  // recordingStore.ts's RecordingEntry.segments doc comment.
  segments?: SpeakerSegment[]
  speakerNames?: Record<string, string>
}

/** Stable speaker-id ordering + "Speaker N" fallback naming — mirrors
 * dictation/conversation.ts's speakerOrder()/displayName() (kept as a small
 * renderer-local copy per this file's existing "preload/renderer own their
 * types" convention rather than importing a main-process module). */
function speakerOrderOf(segments: SpeakerSegment[]): string[] {
  const seen: string[] = []
  for (const s of segments) {
    if (!seen.includes(s.speaker)) seen.push(s.speaker)
  }
  return seen
}

function speakerDisplayName(speaker: string, names: Record<string, string>, order: string[]): string {
  const name = names[speaker]?.trim()
  if (name) return name
  const idx = order.indexOf(speaker)
  return idx !== -1 ? `Speaker ${idx + 1}` : speaker
}

/* ─── ROUGH-FIRST on-demand cleanup (v1.4 PR2) ───
 *
 * By default (settings.cleanupAuto === false) the raw transcript pastes
 * instantly after dictation — this panel is where cleanup becomes something
 * you ask for afterward, per recording: plain full/light cleanup, one of the
 * user's "format to X" templates, or a one-off custom instruction. Fail-soft
 * mirrors the auto path's invariant, just surfaced differently: a provider
 * failure never throws or shows an error dialog, it shows a quiet inline
 * "AI unreachable — raw kept" hint next to the action instead.
 */

type CleanupMode = 'off' | 'light' | 'full'

interface CleanupTemplate {
  id: string
  name: string
  prompt: string
}

interface CleanupRequestOptions {
  mode?: CleanupMode
  templateId?: string
  customInstruction?: string
}

interface CleanupUIResult {
  text: string
  ok: boolean
  cleanedWith: string
}

const STATUS_LABELS: Record<RecordingEntry['status'], string> = {
  completed: 'Completed',
  failed: 'Failed',
  pending: 'Pending'
}

const CLEANUP_UNREACHABLE_HINT = 'AI unreachable — raw kept.'

/** Recordings being transcribed again. Outside the view, because that goes away when another tab is opened. */
let working: readonly string[] = []
const workingListeners = new Set<() => void>()
function setWorking(ids: readonly string[]): void {
  working = ids
  workingListeners.forEach((tell) => tell())
}
function onWorkingChange(tell: () => void): () => void {
  workingListeners.add(tell)
  return () => { workingListeners.delete(tell) }
}

export function RecordingsView(): ReactElement {
  const { theme } = useTheme()
  const [recordings, setRecordings] = useState<RecordingEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [historyUnreadable, setHistoryUnreadable] = useState(false)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [deleteAllConfirm, setDeleteAllConfirm] = useState(false)
  // Per-day "Delete this day" confirm state (recordings:deleteByDate) — keyed
  // by the YYYY-MM-DD group key so each day's confirm toggle is independent,
  // mirroring the single-boolean deleteAllConfirm pattern above.
  const [deleteDayConfirm, setDeleteDayConfirm] = useState<Record<string, boolean>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The transcript search query lives HERE, not inside TranscriptSearch, because
  // opening a result renders the recording detail instead of this list — which
  // unmounts the search box. Held one level up, the query (and with it the
  // results, re-fetched on remount) is still there when the user comes back,
  // so checking several matches in turn doesn't mean retyping each time.
  const [searchQuery, setSearchQuery] = useState('')
  // While there's a query the results panel stands in for the full recordings
  // list (see TranscriptSearch).
  const searchActive = searchQuery.trim().length > 0
  // Surfaces a delete/reprocess IPC rejection instead of letting it become an
  // unhandled promise rejection with the confirm/loading state left stale.
  const [actionError, setActionError] = useState<string | null>(null)
  // Sealed history that cannot be opened (key/keychain gone): explicit state + Reset, never an
  // empty list that silently starts new history. Fail-soft if the bridge is absent.
  const [historyLocked, setHistoryLocked] = useState(false)
  const [historyTransient, setHistoryTransient] = useState(false)
  const [historyUnavailable, setHistoryUnavailable] = useState(false)
  const [resetConfirm, setResetConfirm] = useState(false)
  const refreshLocked = useCallback(async (): Promise<boolean> => {
    try {
      const st = await window.api.history?.getEncryption()
      const locked = shouldShowLockedNotice(st)
      setHistoryLocked(locked)
      setHistoryTransient(!!st && isTransientLock(st))
      setHistoryUnavailable(!!st && isIndexUnavailableStatus(st))
      return locked
    } catch {
      setHistoryLocked(false)
      setHistoryTransient(false)
      setHistoryUnavailable(false)
      return false
    }
  }, [])

  // On-demand cleanup UI state (v1.4 PR2). `cleanupResults` holds the
  // in-memory result of the most recent "Clean up" call per recording id —
  // it's seeded from rec.cleanedText/cleanedWith (persisted on the entry by
  // the main process) the first time a recording is looked at, and updated
  // in place after a fresh on-demand call so the panel doesn't need a full
  // reload to show a new result.
  const [cleanupResults, setCleanupResults] = useState<Record<string, CleanupUIResult>>({})
  const [cleanupBusyId, setCleanupBusyId] = useState<string | null>(null)
  // IPC/transport-level failure (e.g. no handler registered) is distinct
  // from a fail-soft `ok: false` result — both render the same quiet inline
  // hint, but this one means the call never got a structured answer back.
  const [cleanupIpcError, setCleanupIpcError] = useState<Record<string, string | undefined>>({})
  const [cleanedCopiedId, setCleanedCopiedId] = useState<string | null>(null)
  const [cleanupDefaults, setCleanupDefaults] = useState<{ cleanupEnabled: boolean; mode: CleanupMode; templates: CleanupTemplate[] }>({
    // Default true (matches settingsManager.ts's DEFAULT_SETTINGS.cleanupEnabled)
    // until settings.load() resolves, so the button doesn't flash hidden then
    // shown on the common case where cleanup is enabled.
    cleanupEnabled: true,
    mode: 'full',
    templates: []
  })

  // Group-conversation mode capture (multi-speaker recording) — an in-app
  // record button, NOT a global hotkey (mirrors the mobile app's own
  // Conversation screen). `conversationAvailable` gates the button on
  // whether a diarizing provider (ElevenLabs/Deepgram/AssemblyAI) is
  // configured, same guard as SettingsStore.makeConversationTranscriber().
  const [conversationAvailable, setConversationAvailable] = useState(true)
  // The recording itself belongs to the bar (see useDictation.ts), so closing or
  // leaving this view does not touch it. Here we only show it and offer Stop.
  const [captureStartedAt, setCaptureStartedAt] = useState<number | null>(null)
  const [captureElapsed, setCaptureElapsed] = useState(0)
  const isCapturing = captureStartedAt !== null
  useEffect(() => {
    const show = (st: { active: boolean; startedAt: number | null }): void => setCaptureStartedAt(st.active ? st.startedAt : null)
    window.api.conversation.state().then(show).catch(() => {})
    return window.api.conversation.onState(show)
  }, [])
  useEffect(() => {
    if (captureStartedAt === null) return undefined
    const tick = (): void => setCaptureElapsed(Math.max(0, (Date.now() - captureStartedAt) / 1000))
    tick()
    const iv = setInterval(tick, 250)
    return () => clearInterval(iv)
  }, [captureStartedAt])

  useEffect(() => {
    let cancelled = false
    window.api.conversation
      .available()
      .then((available) => {
        if (!cancelled) setConversationAvailable(available)
      })
      .catch(() => {
        // Fail-soft: leave the button enabled rather than hiding a feature
        // because the availability check itself failed to answer.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const s = makeStyles(theme)

  const loadRecordings = useCallback(async () => {
    try {
      const list = await window.api.recordings.list()
      setRecordings(list.sort((a, b) => b.timestamp - a.timestamp))
      setHistoryUnreadable(false)
    } catch (err) {
      setRecordings([])
      setHistoryUnreadable(isIndexUnavailableError(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadRecordings()
    refreshLocked()
    return window.api.recordings.onChanged(() => { void loadRecordings() })
  }, [loadRecordings, refreshLocked])

  const handleTryAgain = useCallback(async () => {
    setResetConfirm(false)
    if (await refreshLocked()) setActionError(TRY_AGAIN_STILL_LOCKED)
    else {
      setActionError(null)
      await loadRecordings()
    }
  }, [refreshLocked, loadRecordings])

  const handleResetLocked = useCallback(async () => {
    if (!resetConfirm) {
      setResetConfirm(true)
      return
    }
    try {
      const res = await window.api.history.resetLocked(historyTransient ? { confirmDestroy: true } : undefined)
      setActionError(res.ok ? undeletedMessage(res.undeleted) : RESET_FAILED_MESSAGE)
    } catch {
      setActionError('Failed to reset history. Please try again.')
    }
    setResetConfirm(false)
    await refreshLocked()
    await loadRecordings()
  }, [resetConfirm, historyTransient, refreshLocked, loadRecordings])

  useEffect(() => {
    let cancelled = false
    window.api.settings
      .load()
      .then((settings) => {
        if (cancelled) return
        setCleanupDefaults({
          cleanupEnabled: (settings.cleanupEnabled as boolean | undefined) ?? true,
          mode: (settings.cleanupMode as CleanupMode | undefined) ?? 'full',
          templates: settings.cleanupTemplates ?? []
        })
      })
      .catch(() => {
        // Fail-soft: keep the built-in 'full' / no-templates default rather
        // than blocking the recordings list on a settings load error.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleCleanup = useCallback(async (id: string, options: CleanupRequestOptions) => {
    setCleanupBusyId(id)
    setCleanupIpcError((prev) => ({ ...prev, [id]: undefined }))
    try {
      const result = await window.api.recordings.cleanup(id, options)
      setCleanupResults((prev) => ({ ...prev, [id]: result }))
    } catch {
      // Fail-soft: never a dialog, just the same quiet inline hint a
      // provider-level failure would show.
      setCleanupIpcError((prev) => ({ ...prev, [id]: CLEANUP_UNREACHABLE_HINT }))
    } finally {
      setCleanupBusyId(null)
    }
  }, [])

  const handleCopyCleaned = useCallback(async (id: string, text: string) => {
    await navigator.clipboard.writeText(text)
    setCleanedCopiedId(id)
    setTimeout(() => setCleanedCopiedId(null), 1500)
  }, [])

  /** The recording whose delete button was pressed once. The second press deletes, as with "Delete All". */
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  useEffect(() => {
    if (!deleteConfirmId) return undefined
    const t = setTimeout(() => setDeleteConfirmId(null), 3000)
    return () => clearTimeout(t)
  }, [deleteConfirmId])

  /** True only when the recording is gone. */
  const handleDelete = useCallback(async (id: string): Promise<boolean> => {
    if (deleteConfirmId !== id) {
      setDeleteConfirmId(id)
      return false
    }
    setDeleteConfirmId(null)
    try {
      setActionError(null)
      await window.api.recordings.delete(id)
      await loadRecordings()
      return true
    } catch (err) {
      console.error('[Whisperio] Failed to delete recording:', err)
      setActionError('Failed to delete recording. Please try again.')
      return false
    }
  }, [deleteConfirmId, loadRecordings])

  /** The button that had the focus is gone: go on with the next recording, or the list itself. */
  const focusAfterDelete = (id: string): void => {
    const at = recordings.findIndex((r) => r.id === id)
    const next = recordings[at + 1] ?? recordings[at - 1]
    requestAnimationFrame(() => (document.getElementById(next ? `recording-${next.id}` : 'recordings-list') ?? document.getElementById('recordings-list'))?.focus())
  }

  const handleDeleteAll = useCallback(async () => {
    if (!deleteAllConfirm) {
      setDeleteAllConfirm(true)
      setTimeout(() => setDeleteAllConfirm(false), 3000)
      return
    }
    try {
      setActionError(null)
      const res = await window.api.recordings.deleteAll()
      const warn = undeletedMessage(res ? res.undeleted : 0, res ? res.plaintext === true : false)
      if (warn) setActionError(warn)
      setDeleteAllConfirm(false)
      await loadRecordings()
    } catch (err) {
      console.error('[Whisperio] Failed to delete all recordings:', err)
      setDeleteAllConfirm(false)
      setActionError('Failed to delete all recordings. Please try again.')
    }
  }, [deleteAllConfirm, loadRecordings])

  const handleDeleteDay = useCallback(async (dateKey: string) => {
    if (!deleteDayConfirm[dateKey]) {
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: true }))
      setTimeout(() => {
        setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      }, 3000)
      return
    }
    try {
      setActionError(null)
      await window.api.recordings.deleteByDate(dateKey)
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      await loadRecordings()
    } catch (err) {
      console.error('[Whisperio] Failed to delete recordings for day:', dateKey, err)
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      setActionError('Failed to delete recordings for that day. Please try again.')
    }
  }, [deleteDayConfirm, loadRecordings])

  const workingIds = useSyncExternalStore(onWorkingChange, () => working)
  const handleReprocess = useCallback(async (id: string) => {
    if (working.includes(id)) return // answers at once, so a double click cannot send the recording twice
    setWorking([...working, id])
    try {
      setActionError(null)
      // Local models cannot read the stored format, and only a window can convert it.
      let wav: ArrayBuffer | null = null
      const settings = await window.api.settings.load()
      if (planAudioFormats(settings.providerChain, settings.experimentalParakeet === true).needsWav) {
        try {
          const audio = await window.api.recordings.getAudio(id)
          if (audio) wav = await webmToWav(new Uint8Array(audio).buffer)
        } catch (err) {
          console.error('[Whisperio] The recording could not be converted for a local model:', (err as Error)?.name)
        }
      }
      await window.api.recordings.reprocess(id, wav)
      await loadRecordings()
    } catch (err) {
      console.error('[Whisperio] Failed to reprocess recording:', err)
      setActionError(`Failed to reprocess recording, nothing was changed. ${friendlyError(err instanceof Error ? err.message : '')}`.trim())
    } finally {
      setWorking(working.filter((other) => other !== id))
    }
  }, [loadRecordings])

  const handleCopy = useCallback(async (id: string, text: string) => {
    await navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1500)
  }, [])

  const startConversation = useCallback(async () => {
    setActionError(null)
    try {
      if (!(await window.api.conversation.start())) setActionError('Something else is being recorded. Stop it first.')
    } catch (err) {
      console.error('[Whisperio] Conversation did not start:', err)
      setActionError('The recording did not start. Please try again.')
    }
  }, [])

  const formatDate = (timestamp: number): string => {
    const d = new Date(timestamp)
    const pad = (n: number): string => n.toString().padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  // Group key for recordings:deleteByDate — deliberately independent of
  // formatDate's display string above. Must match recordingStore.ts's
  // deleteRecordingsByDate grouping exactly (local time, zero-padded,
  // YYYY-MM-DD) or a day header's "Delete this day" would delete the wrong
  // set of recordings.
  const dayKeyOf = (timestamp: number): string => {
    const d = new Date(timestamp)
    const pad = (n: number): string => n.toString().padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  const truncateText = (text: string, maxLen: number = 400): string => {
    if (text.length <= maxLen) return text
    return text.slice(0, maxLen) + '...'
  }

  const formatSize = (bytes: number): string => {
    if (!bytes) return '—'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  const statusIcon = (status: string): { char: string; color: string } => {
    switch (status) {
      case 'completed':
        return { char: '\u2713', color: theme.success }
      case 'failed':
        return { char: '\u2717', color: theme.danger }
      default:
        // Pending/processing \u2192 amber warning token. Mirrors wz-recordings
        // statusIcon's theme.warning; was a hardcoded #eab308 that couldn't
        // adapt to light mode. --wsp-warning is theme-aware (dark/light).
        return { char: '\u25CC', color: 'var(--wsp-warning)' }
    }
  }

  if (loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, justifyContent: 'center', alignItems: 'center', background: theme.bg }}>
        <p style={{ color: theme.textMuted, fontSize: '13px', letterSpacing: '0.02em' }}>Loading recordings…</p>
      </div>
    )
  }

  const selectedRec = selectedId ? recordings.find((r) => r.id === selectedId) ?? null : null
  if (selectedRec) {
    // Seed from the persisted cleanedText/cleanedWith (main process) until a
    // fresh on-demand call in this session produces a newer in-memory result.
    const cleaned: CleanupUIResult | null =
      cleanupResults[selectedRec.id] ??
      (selectedRec.cleanedText ? { text: selectedRec.cleanedText, ok: true, cleanedWith: selectedRec.cleanedWith ?? '' } : null)
    const cleanupHint = cleanupIpcError[selectedRec.id] ?? (cleaned && !cleaned.ok ? CLEANUP_UNREACHABLE_HINT : undefined)

    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
        {actionError && (
          <div
            role="alert"
          data-testid="recordings-action-error"
            style={{
              margin: '14px 14px 0',
              padding: '8px 12px',
              borderRadius: 8,
              fontSize: 12,
              color: theme.danger,
              background: tint(theme.danger, 10),
              border: `1px solid ${theme.danger}`
            }}
          >
            {actionError}
          </div>
        )}
        <div style={s.scrollArea}>
        <RecordingDetail
          theme={theme}
          s={s}
          rec={selectedRec}
          onBack={() => {
            const id = selectedRec.id
            setSelectedId(null)
            requestAnimationFrame(() => document.getElementById(`recording-${id}`)?.focus())
          }}
          onCopy={() => selectedRec.transcription && handleCopy(selectedRec.id, selectedRec.transcription)}
            copied={copiedId === selectedRec.id}
            onReprocess={() => handleReprocess(selectedRec.id)}
            reprocessing={workingIds.includes(selectedRec.id)}
            deleteConfirm={deleteConfirmId === selectedRec.id}
            onDelete={async () => {
              if (await handleDelete(selectedRec.id)) {
                setSelectedId(null)
                focusAfterDelete(selectedRec.id)
              }
            }}
            formatDate={formatDate}
            formatSize={formatSize}
            statusIcon={statusIcon}
            cleanupEnabled={cleanupDefaults.cleanupEnabled}
            cleanupMode={cleanupDefaults.mode}
            cleanupTemplates={cleanupDefaults.templates}
            cleanupBusy={cleanupBusyId === selectedRec.id}
            cleanupResult={cleaned}
            cleanupHint={cleanupHint}
            cleanedCopied={cleanedCopiedId === selectedRec.id}
            onCleanup={(options) => handleCleanup(selectedRec.id, options)}
            onCopyCleaned={() => cleaned?.text && handleCopyCleaned(selectedRec.id, cleaned.text)}
          />
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* Toolbar */}
      <div style={s.toolbar}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>{recordings.length} recording{recordings.length !== 1 ? 's' : ''}</span>
          {recordings.length > 0 && <span style={s.recordingCount}>Latest first. Click any row for details.</span>}
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            onClick={isCapturing ? () => window.api.dictation.requestStop() : startConversation}
            disabled={!conversationAvailable && !isCapturing}
            data-testid="conversation-record-button"
            title={
              conversationAvailable || isCapturing
                ? isCapturing
                  ? 'Stop conversation recording'
                  : 'Start a new conversation recording'
                : 'Add an ElevenLabs, OpenAI, Deepgram or AssemblyAI key to transcribe conversations'
            }
            style={{
              ...s.toolbarButton,
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              padding: '6px 12px',
              color: isCapturing ? theme.bg : theme.text,
              background: isCapturing ? theme.danger : theme.bgSecondary,
              borderColor: isCapturing ? theme.danger : theme.border,
              opacity: !conversationAvailable && !isCapturing ? 0.5 : 1,
              cursor: !conversationAvailable && !isCapturing ? 'not-allowed' : 'pointer'
            }}
          >
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: isCapturing ? 2 : 999,
                background: isCapturing ? theme.bg : theme.danger
              }}
            />
            {isCapturing ? `Stop · ${formatClock(captureElapsed)}` : 'New Conversation'}
          </button>
          <button
            onClick={loadRecordings}
            style={s.toolbarButton}
            title="Refresh"
            aria-label="Refresh"
            onMouseEnter={(e) => {
              e.currentTarget.style.background = theme.bgTertiary
              e.currentTarget.style.borderColor = theme.borderHover
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = theme.bgSecondary
              e.currentTarget.style.borderColor = theme.border
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
          </button>
          {recordings.length > 0 && (
            <button
              onClick={handleDeleteAll}
              style={{
                ...s.toolbarButton,
                color: deleteAllConfirm ? theme.bg : theme.danger,
                background: deleteAllConfirm ? theme.danger : theme.bgSecondary,
                borderColor: deleteAllConfirm ? theme.danger : theme.border
              }}
              title="Delete all recordings"
              onMouseEnter={(e) => {
                if (!deleteAllConfirm) {
                  e.currentTarget.style.background = tint(theme.danger, 15)
                  e.currentTarget.style.borderColor = theme.danger
                }
              }}
              onMouseLeave={(e) => {
                if (!deleteAllConfirm) {
                  e.currentTarget.style.background = theme.bgSecondary
                  e.currentTarget.style.borderColor = theme.border
                }
              }}
            >
              {deleteAllConfirm ? 'Confirm?' : 'Delete All'}
            </button>
          )}
        </div>
      </div>

      {!conversationAvailable && !isCapturing && (
        <div style={{ padding: '8px 20px', fontSize: 12, color: theme.textMuted }}>
          To record a conversation, add an ElevenLabs, OpenAI, Deepgram or AssemblyAI key.
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="recordings-action-error"
          style={{
            margin: '0 14px 10px',
            padding: '8px 12px',
            borderRadius: 8,
            fontSize: 12,
            color: theme.danger,
            background: tint(theme.danger, 10),
            border: `1px solid ${theme.danger}`
          }}
        >
          {actionError}
        </div>
      )}

      {historyLocked && (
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
          <div style={{ fontWeight: 600 }}>{historyUnavailable ? INDEX_UNAVAILABLE_MESSAGE : historyTransient ? LOCKED_TRANSIENT_MESSAGE : LOCKED_MESSAGE}</div>
          {resetConfirm && !historyUnavailable && (
            <div style={{ margin: '4px 0', color: theme.textMuted }}>
              {(historyTransient ? RESET_TRANSIENT_CONFIRM : RESET_CONFIRM).body}
            </div>
          )}
          {(historyTransient || historyUnavailable) && (
            <button
              onClick={handleTryAgain}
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
          {!historyUnavailable && (<button
            onClick={handleResetLocked}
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
            {resetConfirm ? (historyTransient ? RESET_TRANSIENT_CONFIRM.confirmLabel : 'Confirm reset') : historyTransient ? 'Reset history...' : 'Reset history'}
          </button>)}
        </div>
      )}

      {/* Recordings list */}
      <div id="recordings-list" tabIndex={-1} style={{ ...s.scrollArea, outline: 'none' }}>
        <div style={s.container}>
          {/* Full-text search across every saved transcript. Owns its own
              query/results state; activating a result reuses this view's
              existing selection flow (setSelectedId) rather than opening
              recordings a second way. */}
          <TranscriptSearch
            theme={theme}
            formatDate={formatDate}
            onOpenRecording={setSelectedId}
            query={searchQuery}
            onQueryChange={setSearchQuery}
          />
          {historyUnreadable && (
            <div
              data-testid="recordings-history-unreadable"
              role="alert"
              style={{
                margin: '14px 14px 0',
                padding: '8px 12px',
                borderRadius: 8,
                fontSize: 12,
                color: theme.danger,
                background: tint(theme.danger, 10),
                border: `1px solid ${theme.danger}`,
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                justifyContent: 'space-between'
              }}
            >
              <span>{HISTORY_UNREADABLE_MESSAGE}</span>
              <button onClick={loadRecordings} style={s.toolbarButton}>
                Retry
              </button>
            </div>
          )}
          {searchActive ? null : recordings.length === 0 && !historyUnreadable ? (
            <div style={s.emptyState}>
              <div style={{
                width: '56px',
                height: '56px',
                borderRadius: '16px',
                background: theme.bgTertiary,
                border: `1px solid ${theme.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: theme.textMuted,
                marginBottom: '14px'
              }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2a10 10 0 1 0 10 10" />
                  <polyline points="22 2 22 8 16 8" />
                </svg>
              </div>
              <p style={{ color: theme.text, fontSize: '14px', fontWeight: 600 }}>
                No recordings yet
              </p>
              <p style={{ color: theme.textMuted, fontSize: '12px', marginTop: '4px', maxWidth: '260px', lineHeight: 1.5 }}>
                Recordings will appear here after you dictate
              </p>
            </div>
          ) : (
            // Recordings are already sorted latest-first (loadRecordings),
            // so a day header only needs to fire when the group key changes
            // relative to the previous row — no extra sort/grouping pass.
            (() => {
              const dayCounts = recordings.reduce<Record<string, number>>((acc, r) => {
                const k = dayKeyOf(r.timestamp)
                acc[k] = (acc[k] ?? 0) + 1
                return acc
              }, {})
              let lastDayKey: string | null = null

              return recordings.map((rec) => {
                const isHovered = hoveredId === rec.id
                const si = statusIcon(rec.status)
                const dayKey = dayKeyOf(rec.timestamp)
                const showDayHeader = dayKey !== lastDayKey
                lastDayKey = dayKey
                const dayConfirming = deleteDayConfirm[dayKey] ?? false

                return (
                  <Fragment key={rec.id}>
                    {showDayHeader && (
                      <div style={s.dayHeader} data-testid={`day-header-${dayKey}`}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={s.dayHeaderDate}>{dayKey}</span>
                          <span style={s.recordingMeta}>{dayCounts[dayKey]} recording{dayCounts[dayKey] !== 1 ? 's' : ''}</span>
                        </div>
                        <button
                          onClick={() => handleDeleteDay(dayKey)}
                          style={{
                            ...s.toolbarButton,
                            padding: '4px 10px',
                            fontSize: '11px',
                            color: dayConfirming ? theme.bg : theme.danger,
                            background: dayConfirming ? theme.danger : theme.bgSecondary,
                            borderColor: dayConfirming ? theme.danger : theme.border
                          }}
                          title="Delete all recordings from this day"
                          onMouseEnter={(e) => {
                            if (!dayConfirming) {
                              e.currentTarget.style.background = tint(theme.danger, 15)
                              e.currentTarget.style.borderColor = theme.danger
                            }
                          }}
                          onMouseLeave={(e) => {
                            if (!dayConfirming) {
                              e.currentTarget.style.background = theme.bgSecondary
                              e.currentTarget.style.borderColor = theme.border
                            }
                          }}
                        >
                          {dayConfirming ? 'Confirm?' : 'Delete this day'}
                        </button>
                      </div>
                    )}
                    <div
                      style={{
                        ...s.recordingRow,
                        cursor: 'pointer',
                        borderColor: isHovered ? theme.accent : theme.border
                      }}
                      onClick={() => setSelectedId(rec.id)}
                      onMouseEnter={() => setHoveredId(rec.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      // Keyboard focus shows the row's actions just like the mouse does.
                      onFocus={() => setHoveredId(rec.id)}
                      onBlur={() => setHoveredId(null)}
                    >
                  {/* Status icon */}
                  <div style={{ ...s.statusIcon, color: si.color }} role="img" aria-label={STATUS_LABELS[rec.status]}>
                    {si.char}
                  </div>

                  {/* Content */}
                  <button type="button" id={`recording-${rec.id}`} style={s.recordingContent}>
                    <span style={s.recordingHeader}>
                      <span style={s.recordingDate} title={formatDate(rec.timestamp)}>{formatDate(rec.timestamp).slice(11, 16)}</span>
                      <span style={s.recordingMeta}>{formatDuration(rec.duration)}</span>
                      <span style={s.recordingMeta}>{providerName(rec.provider)}</span>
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
                      {workingIds.includes(rec.id)
                        ? 'Transcribing again…'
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
                      opacity: isHovered ? 1 : 0,
                      pointerEvents: isHovered ? 'auto' : 'none'
                    }}
                  >
                    {rec.status === 'completed' && rec.transcription && (
                      <button
                        onClick={() => handleCopy(rec.id, rec.transcription!)}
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
                        {copiedId === rec.id ? (
                          <span style={{ fontSize: '12px', color: theme.success }}>{'\u2713'}</span>
                        ) : (
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                          </svg>
                        )}
                      </button>
                    )}
                    <button
                      onClick={() => handleReprocess(rec.id)}
                      disabled={workingIds.includes(rec.id)}
                      style={s.actionButton}
                      title="Reprocess"
                      aria-label="Reprocess"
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
                    <button
                      onClick={async () => { if (await handleDelete(rec.id)) focusAfterDelete(rec.id) }}
                      style={deleteConfirmId === rec.id ? { ...s.actionButton, width: 'auto', padding: '0 8px', color: theme.danger, fontSize: '12px', fontWeight: 600 } : s.actionButton}
                      title={deleteConfirmId === rec.id ? 'Click again to delete' : 'Delete'}
                      aria-label={deleteConfirmId === rec.id ? 'Delete this recording? Press again to confirm' : 'Delete'}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = tint(theme.danger, 15)
                        e.currentTarget.style.color = theme.danger
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = 'transparent'
                        e.currentTarget.style.color = theme.textMuted
                      }}
                    >
                      {deleteConfirmId === rec.id ? 'Delete?' : (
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
                  </Fragment>
                )
              })
            })()
          )}
        </div>
      </div>
    </div>
  )
}

/* Standalone window wrapper (own title bar + full height). */
export function RecordingsPanel(): ReactElement {
  const { theme } = useTheme()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: theme.bg }}>
      <TitleBar title="Whisperio Recordings" />
      <RecordingsView />
    </div>
  )
}

/* --- Recording detail sub-page --- */

function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'ogg') return 'audio/ogg'
  if (ext === 'm4a') return 'audio/mp4'
  return 'audio/webm'
}

/**
 * Group-conversation mode's "WHAT THEY SAID" section (see DetailView.swift on
 * the mobile app for the reference) — one row per SpeakerSegment with a
 * clickable speaker chip. Clicking a chip opens an inline rename input;
 * submitting persists the new name via recordings.renameSpeaker (main
 * process recomputes rec.transcription from the untouched segments), and the
 * local speakerNames override is applied immediately so the rename doesn't
 * wait on a full recordings reload.
 */
function ConversationSegments({ theme, rec }: { theme: Theme; rec: RecordingEntry }): ReactElement {
  const segments = rec.segments ?? []
  const [names, setNames] = useState<Record<string, string>>(rec.speakerNames ?? {})
  const [editingSpeaker, setEditingSpeaker] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')

  useEffect(() => {
    setNames(rec.speakerNames ?? {})
  }, [rec.id, rec.speakerNames])

  const order = speakerOrderOf(segments)

  const startEdit = (speaker: string): void => {
    setEditingSpeaker(speaker)
    setDraftName(names[speaker] ?? '')
  }

  const commitEdit = async (speaker: string): Promise<void> => {
    const trimmed = draftName.trim()
    setEditingSpeaker(null)
    if (!trimmed || trimmed === names[speaker]) return
    setNames((prev) => ({ ...prev, [speaker]: trimmed }))
    await window.api.recordings.renameSpeaker(rec.id, speaker, trimmed)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="conversation-segments">
      {segments.map((seg, i) => {
        const label = speakerDisplayName(seg.speaker, names, order)
        const isEditing = editingSpeaker === seg.speaker
        return (
          <div key={`${seg.speaker}-${i}-${seg.start}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {isEditing ? (
              <input
                autoFocus
                aria-label="Speaker name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={() => commitEdit(seg.speaker)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdit(seg.speaker)
                  if (e.key === 'Escape') setEditingSpeaker(null)
                }}
                style={{
                  width: 140,
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.04em',
                  textTransform: 'uppercase',
                  color: theme.accentInk,
                  background: theme.accent,
                  border: 'none',
                  borderRadius: 999,
                  padding: '3px 10px'
                }}
              />
            ) : (
              <button
                onClick={() => startEdit(seg.speaker)}
                title="Rename speaker"
                style={{
                  alignSelf: 'flex-start',
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.04em',
                  textTransform: 'uppercase',
                  color: theme.accentInk,
                  background: theme.accent,
                  border: 'none',
                  borderRadius: 999,
                  padding: '3px 10px',
                  cursor: 'pointer',
                  fontFamily: 'var(--wsp-font-sans)'
                }}
                data-testid={`speaker-chip-${seg.speaker}`}
              >
                {label}
              </button>
            )}
            <div style={{ fontSize: 14.5, color: theme.text, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
              {seg.text}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function RecordingDetail({
  theme,
  s,
  rec,
  onBack,
  onCopy,
  copied,
  onReprocess,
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
  onCleanup,
  onCopyCleaned
}: {
  theme: Theme
  s: ReturnType<typeof makeStyles>
  rec: RecordingEntry
  onBack: () => void
  onCopy: () => void
  copied: boolean
  onReprocess: () => void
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
  onCopyCleaned: () => void
}): ReactElement {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [audioGone, setAudioGone] = useState(false)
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
    ['Size', formatSize(rec.size)]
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

      {audioGone && (
        <div style={{ ...s.playerCard, fontSize: 13, color: theme.textMuted }}>The audio file is not on this computer, so it cannot be played or transcribed again.</div>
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
        <ConversationSegments theme={theme} rec={rec} />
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
        <button
          onClick={onReprocess}
          disabled={reprocessing || audioGone}
          aria-busy={reprocessing}
          style={reprocessing || audioGone ? { ...ghostBtn, opacity: 0.6, cursor: 'default' } : ghostBtn}
          onMouseEnter={(e) => { e.currentTarget.style.borderColor = theme.accent; e.currentTarget.style.color = theme.text }}
          onMouseLeave={(e) => { e.currentTarget.style.borderColor = theme.border; e.currentTarget.style.color = theme.textSecondary }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
          {reprocessing ? 'Transcribing…' : 'Re-transcribe'}
        </button>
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
          />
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

/**
 * "Clean up" trigger + menu: plain full/light cleanup, the user's format-to-X
 * templates (settings.cleanupTemplates), and a one-off custom instruction.
 * Self-contained (no portal/positioning library) — a simple absolutely-
 * positioned panel anchored to the trigger button, matching the rest of this
 * file's "plain inline React, no extra deps" style.
 */
function CleanupMenu({
  theme, ghostBtn, busy, enabled, mode, templates, onSelect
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
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [customText, setCustomText] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const items = (): HTMLElement[] => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  useEffect(() => { if (open) items()[0]?.focus() }, [open])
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
            left: 0,
            zIndex: 20,
            minWidth: 220,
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
              {t.name || 'Untitled template'}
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

function makeStyles(theme: Theme) {
  return {
    container: {
      padding: '16px 20px 22px',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '10px'
    },
    scrollArea: {
      flex: 1,
      overflowY: 'auto' as const,
      overflowX: 'hidden' as const
    },
    toolbar: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '16px',
      padding: '12px 20px',
      borderBottom: `1px solid ${theme.border}`,
      background: theme.bg,
      flexShrink: 0
    },
    recordingCount: {
      fontSize: '11px',
      color: theme.textMuted,
      fontWeight: 500
    } as React.CSSProperties,
    toolbarButton: {
      background: theme.bgSecondary,
      border: `1px solid ${theme.border}`,
      borderRadius: '10px',
      padding: '7px 12px',
      fontSize: '12px',
      fontWeight: 500,
      color: theme.textSecondary,
      cursor: 'pointer',
      whiteSpace: 'nowrap' as const,
      fontFamily: 'var(--wsp-font-sans)',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      transition: 'background 0.15s, border-color 0.15s, color 0.15s'
    } as React.CSSProperties,
    dayHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '10px',
      padding: '6px 2px 2px'
    } as React.CSSProperties,
    dayHeaderDate: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '11px',
      fontWeight: 600,
      letterSpacing: '.04em',
      color: theme.textSecondary
    } as React.CSSProperties,
    recordingRow: {
      background: theme.bgSecondary,
      border: `1px solid ${theme.border}`,
      borderRadius: '14px',
      padding: '14px 16px',
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      // Rows are elevated bordered cards in wz-recordings (redesign branch
      // renders them with theme.e1); the accent border on hover reads against
      // this baseline elevation.
      boxShadow: theme.e1,
      transition: 'border-color 0.15s, transform 0.15s, box-shadow 0.15s',
      position: 'relative' as const
    },
    statusIcon: {
      fontSize: '16px',
      fontWeight: 700,
      width: '24px',
      height: '24px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0
    },
    recordingContent: {
      background: 'none',
      border: 'none',
      padding: 0,
      color: 'inherit',
      textAlign: 'left' as const,
      cursor: 'pointer',
      flex: 1,
      minWidth: 0,
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '4px'
    },
    recordingHeader: {
      display: 'flex',
      alignItems: 'center',
      gap: '10px'
    },
    recordingDate: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '12px',
      fontWeight: 500,
      color: theme.text
    },
    recordingMeta: {
      fontSize: '11px',
      color: theme.textMuted,
      background: theme.bgTertiary,
      padding: '2px 7px',
      borderRadius: '999px'
    },
    recordingText: {
      display: '-webkit-box',
      WebkitLineClamp: 2,
      WebkitBoxOrient: 'vertical' as const,
      fontSize: '13px',
      color: theme.textSecondary,
      lineHeight: '1.45',
      overflow: 'hidden' as const
    },
    actionButtons: {
      display: 'flex',
      alignItems: 'center',
      gap: '2px',
      flexShrink: 0,
      transition: 'opacity 0.15s'
    },
    actionButton: {
      background: 'transparent',
      border: 'none',
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '28px',
      height: '28px',
      borderRadius: '6px',
      color: theme.textMuted,
      transition: 'background 0.15s, color 0.15s'
    } as React.CSSProperties,
    emptyState: {
      display: 'flex',
      flexDirection: 'column' as const,
      alignItems: 'center',
      justifyContent: 'center',
      padding: '76px 20px',
      textAlign: 'center' as const
    },
    detailShell: {
      padding: '20px 26px 28px',
      maxWidth: '1060px',
      margin: '0 auto'
    },
    detailHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      marginBottom: '16px'
    },
    detailKicker: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      letterSpacing: '0.18em',
      textTransform: 'uppercase' as const,
      color: theme.textMuted,
      marginBottom: '4px'
    },
    detailTitle: {
      fontFamily: 'var(--wsp-font-display)',
      fontSize: '18px',
      fontWeight: 600,
      color: theme.text,
      letterSpacing: '-.01em',
      lineHeight: 1.2,
      margin: 0
    },
    detailMetaGrid: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
      gap: '12px',
      paddingBottom: '20px',
      borderBottom: `1px solid ${theme.border}`
    },
    detailMetaItem: {
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '4px'
    },
    detailMetaKey: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      letterSpacing: '.14em',
      textTransform: 'uppercase' as const,
      color: theme.textMuted
    },
    detailMetaValue: {
      fontSize: '13.5px',
      fontWeight: 500,
      color: theme.text
    },
    metaPill: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '5px 10px',
      borderRadius: '999px',
      border: `1px solid ${theme.border}`,
      fontSize: '11px',
      fontWeight: 600,
      textTransform: 'capitalize' as const,
      flexShrink: 0
    },
    playerCard: {
      display: 'flex',
      alignItems: 'center',
      gap: '14px',
      padding: '14px 16px',
      borderRadius: '14px',
      border: `1px solid ${theme.border}`,
      background: `linear-gradient(180deg, ${theme.bgSecondary} 0%, ${theme.bg} 100%)`,
      margin: '22px 0'
    },
    playButton: {
      width: 38,
      height: 38,
      borderRadius: '50%',
      border: 'none',
      background: theme.accent,
      color: theme.accentInk,
      cursor: 'pointer',
      opacity: 1,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      boxShadow: `0 10px 24px -14px ${theme.accentGlow}`
    } as React.CSSProperties,
    progressTrack: {
      flex: 1,
      height: 4,
      borderRadius: 2,
      overflow: 'hidden',
      background: theme.borderHover
    }
  }
}
