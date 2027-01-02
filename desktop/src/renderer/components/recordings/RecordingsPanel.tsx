import { useState, useEffect, useCallback, useRef, useSyncExternalStore, Fragment, type ReactElement, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { isIndexUnavailable as isIndexUnavailableError, HISTORY_UNREADABLE_MESSAGE } from '../../recordings/historyError'
import { useTheme } from '../../ThemeContext'
import { TitleBar } from '../common/TitleBar'
import { TranscriptSearch } from './TranscriptSearch'
import { tint } from '../../theme'
import { formatClock } from '../../formatClock'
import { friendlyError } from '../../../shared/errorText'
import { planAudioFormats } from '../../audio/formatPlan'
import { webmToWav } from '../../audio/webmToWav'
import { isIndexUnavailable as isIndexUnavailableStatus, TRY_AGAIN_STILL_LOCKED, isTransientLock, RESET_FAILED_MESSAGE, shouldShowLockedNotice, undeletedMessage } from '../settings/privacyState'
import { type RecordingEntry, type CleanupMode, type CleanupTemplate, type CleanupRequestOptions, type CleanupUIResult, formatDate, dayKeyOf, dayName, formatSize, hasNoSpeech } from './recording'
import { RecordingDetail } from './RecordingDetail'
import { RecordingRow } from './RecordingRow'
import { CategoryFilter } from './Categories'
import { MAX_AUDIO_BYTES } from '../../../shared/retention'
import { allCategories, type CustomCategory } from '../../../shared/categories'
import { changedSince, DaySummary, type DayDigest, type SummaryState } from './DaySummary'
import { LockedHistory } from './LockedHistory'
import { DayMenu } from './DayMenu'
import { DeleteQuestion } from './DeleteQuestion'
import { Notepad } from './Notepad'
import { dropPages } from './pageSaver'
import { WeekRecap } from './WeekRecap'
import { addFile, readFile, takesFiles, TranscribeFile, useWhereFilesGo } from './TranscribeFile'
import { canUnpack } from '../../../shared/soundFile'
import { mondayOf, weekKey } from '../../../shared/week'
import { makeStyles } from './styles'

/** So many recordings are drawn at first, and more each time the end comes near: thousands at once take seconds. */
const ROWS = 100
/** Each time a bit more than the last: every step draws the whole list again, and fifty of them to the end of 5000 took 17 seconds. */
const moreRows = (rows: number): number => Math.max(ROWS, Math.round(rows / 2))

const CLEANUP_UNREACHABLE_HINT = 'The AI gave no usable answer. Your text is unchanged.'
const CLEANUP_TIMEOUT_HINT = 'The AI took too long. Your text is unchanged.'

/** Recordings being transcribed again. Outside the view, because that goes away when another tab is opened. */
let working: readonly string[] = []
/** Why the last attempt failed, until it was seen. Here for the same reason. */
let reprocessError: string | null = null

/** The file that is being transcribed. Without an id it is still being read. `cancelled` = the person does not want it any more. */
interface FileAtWork { name: string; id?: string; cancelled?: true }
let fileAtWork: FileAtWork | null = null
/** A text that is in no history. It is here until the person closes it or another one takes its place, and nowhere else. */
let fileText: { name: string; text: string } | null = null
/** What main calls the file that is not saved. */
const UNSAVED_FILE = 'file'
/** What became of it, for a screen reader. */
let fileSaid = ''

const workingListeners = new Set<() => void>()

function setWorking(ids: readonly string[]): void {
  working = ids
  workingListeners.forEach((tell) => tell())
}

function setReprocessError(message: string | null): void {
  reprocessError = message
  workingListeners.forEach((tell) => tell())
}
function setFileAtWork(file: FileAtWork | null, said: string): void {
  fileAtWork = file
  fileSaid = said
  workingListeners.forEach((tell) => tell())
}
function setFileText(text: typeof fileText): void {
  fileText = text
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
  /** Which recordings are drawn. After "End" it is only the last ones. */
  const [span, setSpan] = useState({ from: 0, to: ROWS })
  const count = useRef(0)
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
  const [ownError, setOwnError] = useState<string | null>(null)
  const failedReprocess = useSyncExternalStore(onWorkingChange, () => reprocessError)
  const actionError = ownError ?? failedReprocess
  const setActionError = useCallback((message: string | null): void => {
    setOwnError(message)
    setReprocessError(null)
  }, [])
  // Seen here, so it is not shown again on the next visit. One that is still to come stays.
  useEffect(() => () => { if (working.length === 0) setReprocessError(null) }, [])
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
  const [capturePausedAt, setCapturePausedAt] = useState<number | null>(null)
  const isCapturing = captureStartedAt !== null
  useEffect(() => {
    const show = (st: { active: boolean; startedAt: number | null; pausedAt?: number }): void => {
      setCaptureStartedAt(st.active ? st.startedAt : null)
      setCapturePausedAt(st.active ? st.pausedAt ?? null : null)
    }
    window.api.conversation.state().then(show).catch(() => {})
    return window.api.conversation.onState(show)
  }, [])
  useEffect(() => {
    if (captureStartedAt === null) return undefined
    const tick = (): void => setCaptureElapsed(Math.max(0, ((capturePausedAt ?? Date.now()) - captureStartedAt) / 1000))
    tick()
    const iv = setInterval(tick, 250)
    return () => clearInterval(iv)
  }, [captureStartedAt, capturePausedAt])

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

  const [customCategories, setCustomCategories] = useState<CustomCategory[]>([])
  const categories = allCategories(customCategories)
  const [category, setCategory] = useState<string | null>(null)
  useEffect(() => setSpan({ from: 0, to: ROWS }), [category])
  const loadCategories = useCallback(async () => {
    try {
      setCustomCategories(await window.api.recordings.categories())
    } catch { /* the built-in ones are there */ }
  }, [])
  const [digests, setDigests] = useState<Record<string, DayDigest>>({})
  const [summaries, setSummaries] = useState<Record<string, SummaryState | undefined>>({})
  const setSummary = useCallback((day: string, state?: SummaryState) => setSummaries((prev) => ({ ...prev, [day]: state })), [])
  const loadDigests = useCallback(async () => {
    try {
      setDigests(await window.api.recordings.digests())
    } catch {
      setDigests({}) // the recordings themselves are shown either way
    }
  }, [])
  const handleSummarize = useCallback(async (day: string, agreed?: string) => {
    setSummary(day, { kind: 'busy', job: 'summary' })
    try {
      const result = await window.api.recordings.summarizeDay(day, agreed)
      if (result.status === 'confirm') setSummary(day, { kind: 'ask', job: 'summary', recipient: result.recipient, count: result.count })
      else if (result.status === 'error') setSummary(day, { kind: 'error', message: result.message })
      else {
        setDigests((prev) => ({ ...prev, [day]: result.digest }))
        setSummary(day)
      }
    } catch {
      setSummary(day, { kind: 'error', message: 'The summary was not made. Please try again.' })
    }
  }, [setSummary])
  const [notepad, setNotepad] = useState(false)
  /** Counts deletions that may have taken a page of the notepad with them: it is read again then. */
  const [erased, setErased] = useState(0)
  /** The Monday of the week that is shown above the list; null = none. */
  const [week, setWeek] = useState<Date | null>(null)
  const handleSort = useCallback(async (day: string, agreed?: string) => {
    setSummary(day, { kind: 'busy', job: 'sort' })
    try {
      // The list itself comes again with "changed".
      const result = await window.api.recordings.sortDay(day, agreed)
      if (result.status === 'confirm') setSummary(day, { kind: 'ask', job: 'sort', recipient: result.recipient, count: result.count })
      else if (result.status === 'error') setSummary(day, { kind: 'error', message: result.message })
      else setSummary(day, { kind: 'note', message: result.sorted === 0 ? 'No recording fits a category.' : `The AI gave a category to ${result.sorted} recording${result.sorted !== 1 ? 's' : ''}. You can change it in the recording.` })
    } catch {
      setSummary(day, { kind: 'error', message: 'The recordings were not sorted. Please try again.' })
    }
  }, [setSummary])
  const handleRemoveSummary = useCallback(async (day: string) => {
    await window.api.recordings.deleteDigest(day).catch(() => setActionError('The summary was not removed. Please try again.'))
    await loadDigests()
  }, [loadDigests, setActionError])

  /** When the oldest audio starts to be deleted to make room. Null = not soon. */
  const [roomFrom, setRoomFrom] = useState<number | null>(null)
  const loadRecordings = useCallback(async () => {
    window.api.recordings.roomMadeFrom?.().then(setRoomFrom, () => setRoomFrom(null))
    void loadDigests()
    void loadCategories()
    try {
      const list = await window.api.recordings.list()
      // A new one comes first and moves all others: what is drawn after "End" stays the same.
      const added = Math.max(0, list.length - count.current)
      if (count.current > 0 && added > 0) setSpan((sp) => (sp.from > 0 ? { from: sp.from + added, to: sp.to + added } : sp))
      count.current = list.length
      setRecordings(list.sort((a, b) => b.timestamp - a.timestamp))
      setHistoryUnreadable(false)
    } catch (err) {
      setRecordings([])
      setHistoryUnreadable(isIndexUnavailableError(err))
    } finally {
      setLoading(false)
    }
  }, [loadDigests, loadCategories])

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
      setActionError(res.ok ? undeletedMessage(res.undeleted, res.plaintext) : RESET_FAILED_MESSAGE)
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
      if (result.stopped === 'timeout') setCleanupIpcError((prev) => ({ ...prev, [id]: CLEANUP_TIMEOUT_HINT }))
      if (!result.stopped) setCleanupResults((prev) => ({ ...prev, [id]: result }))
    } catch (err) {
      // Fail-soft: never a dialog, just the same quiet inline hint a
      // provider-level failure would show. Unknown settings have their own sentence.
      const own = /(Your settings cannot|The settings file was).*/.exec(err instanceof Error ? err.message : '')
      setCleanupIpcError((prev) => ({ ...prev, [id]: own?.[0] ?? CLEANUP_UNREACHABLE_HINT }))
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

  /** What a deletion left behind, in words. */
  const notepadUnread = useRef(false)
  const sayWhatStays = useCallback(async (askedAboutNotepad: boolean): Promise<void> => {
    const files = await Promise.resolve(window.api.recordings.audioStillThere?.()).catch(() => 0) ?? 0
    const said = [
      files > 0 && `Another program is using ${files} audio file${files === 1 ? '' : 's'} of what you deleted. Whisperio deletes ${files === 1 ? 'it' : 'them'} at the next start.`,
      askedAboutNotepad && notepadUnread.current && 'Your notepad cannot be read right now, so nothing in it was deleted.'
    ].filter(Boolean)
    if (said.length > 0) setActionError(said.join(' '))
  }, [])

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
      await sayWhatStays(false)
      return true
    } catch (err) {
      console.error('[Whisperio] Failed to delete recording:', err)
      setActionError('Failed to delete recording. Please try again.')
      return false
    }
  }, [deleteConfirmId, loadRecordings, sayWhatStays])

  /** The button that had the focus is gone: go on with the next recording, or the list itself. */
  const focusAfterDelete = (id: string): void => {
    const at = recordings.findIndex((r) => r.id === id)
    const next = recordings[at + 1] ?? recordings[at - 1]
    requestAnimationFrame(() => (document.getElementById(next ? `recording-${next.id}` : 'recordings-list') ?? document.getElementById('recordings-list'))?.focus())
  }

  /** A day, or 'all': the question that also asks about the notepad. Until it is answered nothing of the notepad is deleted. */
  const [asking, setAsking] = useState<string | null>(null)
  const askAboutNotepad = (scope: string): void => {
    notepadUnread.current = false
    Promise.resolve().then(() => window.api.recordings.pageDays()).then((days) => {
      if (scope === 'all' ? days.length === 0 : !days.includes(scope)) return
      setDeleteAllConfirm(false)
      setDeleteDayConfirm({})
      setAsking(scope)
    }).catch(() => { notepadUnread.current = true })
  }

  /** The question goes away with the focus in it: back to the button that asked, or on to the list. */
  const stopAsking = (button: string): void => {
    setAsking(null)
    requestAnimationFrame(() => document.getElementById(button)?.focus())
  }
  const focusList = (): void => void requestAnimationFrame(() => document.getElementById('recordings-list')?.focus())

  const handleDeleteAll = async (): Promise<void> => {
    if (!deleteAllConfirm) {
      setDeleteAllConfirm(true)
      setTimeout(() => setDeleteAllConfirm(false), 3000)
      askAboutNotepad('all')
      return
    }
    await deleteAll(false)
  }

  const deleteAll = async (notepadToo: boolean): Promise<void> => {
    setAsking(null)
    try {
      setActionError(null)
      const res = await window.api.recordings.deleteAll(notepadToo)
      if (notepadToo) dropPages() // before anything else is waited for, or a page that is still being tried comes back
      const warn = undeletedMessage(res ? res.undeleted : 0, res ? res.plaintext === true : false)
      if (warn) setActionError(warn)
      else await sayWhatStays(true)
      setDeleteAllConfirm(false)
      setErased((n) => n + 1)
      await loadRecordings()
    } catch (err) {
      console.error('[Whisperio] Failed to delete all recordings:', err)
      setDeleteAllConfirm(false)
      setActionError('Failed to delete all recordings. Please try again.')
    }
  }

  const handleDeleteDay = async (dateKey: string): Promise<void> => {
    if (!deleteDayConfirm[dateKey]) {
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: true }))
      setTimeout(() => {
        setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      }, 3000)
      askAboutNotepad(dateKey)
      return
    }
    await deleteDay(dateKey, false)
    focusList()
  }

  const deleteDay = async (dateKey: string, pageToo: boolean): Promise<void> => {
    setAsking(null)
    try {
      setActionError(null)
      await window.api.recordings.deleteByDate(dateKey, pageToo)
      if (pageToo) dropPages(dateKey)
      setErased((n) => n + 1)
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      await loadRecordings()
      await sayWhatStays(true)
    } catch (err) {
      console.error('[Whisperio] Failed to delete recordings for day:', dateKey, err)
      setDeleteDayConfirm((prev) => ({ ...prev, [dateKey]: false }))
      setActionError('Failed to delete recordings for that day. Please try again.')
    }
  }

  const workingIds = useSyncExternalStore(onWorkingChange, () => working)
  const handleReprocess = useCallback(async (id: string, only?: string): Promise<RecordingEntry | null> => {
    if (working.includes(id)) return null // answers at once, so a double click cannot send the recording twice
    setWorking([...working, id])
    try {
      setActionError(null)
      // Local models cannot read the stored format, and only a window can convert it.
      let wav: ArrayBuffer | null = null
      const settings = await window.api.settings.load()
      if (planAudioFormats(only ? [only] : settings.providerChain, settings.experimentalParakeet === true).needsWav) {
        try {
          const audio = canUnpack(await window.api.recordings.get(id)) ? await window.api.recordings.getAudio(id) : null
          if (audio) wav = await webmToWav(new Uint8Array(audio).buffer)
        } catch (err) {
          console.error('[Whisperio] The recording could not be converted for a local model:', (err as Error)?.name)
        }
      }
      const entry = fileAtWork?.id === id && fileAtWork.cancelled // while it was being prepared: nobody has got it
        ? await window.api.recordings.update(id, { status: 'failed', error: 'This transcription was cancelled.' })
        : await window.api.recordings.reprocess(id, wav, ...(only ? [only] : []))
      await loadRecordings()
      return entry
    } catch (err) {
      // It was deleted meanwhile: a recording with a text is cancelled for no other reason.
      if (err instanceof Error && err.message.includes('This transcription was cancelled.')) return null
      console.error('[Whisperio] Failed to reprocess recording:', err)
      setReprocessError(`Failed to reprocess recording, nothing was changed. ${friendlyError(err instanceof Error ? err.message : '')}`.trim())
      return null
    } finally {
      setWorking(working.filter((other) => other !== id))
    }
  }, [loadRecordings])

  const fileShown = useSyncExternalStore(onWorkingChange, () => fileAtWork)
  const fileNews = useSyncExternalStore(onWorkingChange, () => fileSaid)
  const textShown = useSyncExternalStore(onWorkingChange, () => fileText)
  const whereFiles = useWhereFilesGo()
  /** For who saves no recordings. Gives what to say about it. */
  const transcribeUnsaved = async (name: string, { bytes, seconds }: { bytes: ArrayBuffer; seconds: number }, needsWav: boolean): Promise<string> => {
    const cancelled = (): boolean => (fileAtWork as FileAtWork | null)?.cancelled === true
    setFileAtWork({ name, id: UNSAVED_FILE }, fileSaid)
    try {
      const wav = needsWav && canUnpack({ fromFile: true, duration: seconds }) ? await webmToWav(bytes.slice(0)).catch(() => null) : null
      if (cancelled()) return 'Cancelled.'
      const { text, inHistory } = await window.api.recordings.transcribeUnsaved(bytes, seconds, wav)
      if (inHistory) return 'The file was transcribed. The text is in the list.'
      setFileText({ name, text })
      return 'The file was transcribed. The text is above the list.'
    } catch (err) {
      if (cancelled()) return 'Cancelled.'
      throw new Error(`${name}: ${friendlyError(err instanceof Error ? err.message : '').replace(/([^.!?)])$/, '$1.')}`)
    }
  }
  const handleFile = async (file: File): Promise<void> => {
    if (fileAtWork) return
    setActionError(null)
    setFileAtWork({ name: file.name }, 'Transcribing the file.')
    let said = ''
    try {
      const read = await readFile(file)
      const settings = await window.api.settings.load()
      if (settings.saveRecordings === false) {
        said = await transcribeUnsaved(file.name, read, planAudioFormats(settings.providerChain, settings.experimentalParakeet === true).needsWav)
        return
      }
      const id = await addFile(read)
      setFileAtWork({ name: file.name, id }, fileSaid)
      const entry = await handleReprocess(id)
      // It was not even asked for. "Processing..." would stand there for nothing.
      if (!entry) await window.api.recordings.update(id, { status: 'failed', error: 'This file was not transcribed yet. Choose Transcribe again.' }).catch(() => null)
      if (entry?.status === 'completed' && entry.transcription) said = 'The file was transcribed. The text is in the list.'
      else if ((fileAtWork as FileAtWork | null)?.cancelled) said = 'Cancelled. The file is in the list, where you can transcribe it again.'
      else if (entry?.error) setReprocessError(`${file.name}: ${friendlyError(entry.error).replace(/([^.!?)])$/, '$1.')} A copy of the file is in the list, where you can transcribe it again.`)
    } catch (err) {
      setReprocessError(err instanceof Error ? err.message : 'The file was not transcribed. Please try again.')
    } finally {
      setFileAtWork(null, said)
    }
  }
  const cancelFile = (): void => {
    if (!fileAtWork?.id) return
    setFileAtWork({ ...fileAtWork, cancelled: true }, fileSaid)
    void window.api.recordings.cancelReprocess(fileAtWork.id)
    document.getElementById('transcribe-file')?.focus() // the button that had it goes away
  }

  const handleDeleteAudio = async (id: string): Promise<void> => {
    setActionError(null)
    const ok = await window.api.recordings.deleteAudio(id).catch(() => false)
    if (!ok) setActionError('The audio was not deleted. Please try again.')
    await loadRecordings()
  }
  const changeCategory = async (change: () => Promise<unknown>): Promise<void> => {
    setActionError(null)
    try {
      await change()
    } catch {
      setActionError('The category was not changed. Please try again.')
    }
    await loadRecordings()
  }
  const handleNewCategory = (recordingId: string, label: string): Promise<void> => changeCategory(async () => {
    const id = await window.api.recordings.addCategory(label)
    if (!id) throw new Error('no category')
    await window.api.recordings.update(recordingId, { category: id })
  })

  const handleCopy = useCallback(async (id: string, text: string) => {
    await navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1500)
  }, [])

  /** What was saved last, for a moment: a recording id or a day. */
  const [savedKey, setSavedKey] = useState<string | null>(null)
  useEffect(() => {
    if (!savedKey) return undefined
    const t = setTimeout(() => setSavedKey(null), 1500)
    return () => clearTimeout(t)
  }, [savedKey])
  const handleSaveToFile = useCallback(async (scope: { id: string } | { day: string }) => {
    setActionError(null)
    setSavedKey(null) // "Saved" from the last time must not stand next to a new failure
    const result = await window.api.recordings.saveToFile(scope).catch(() => 'unread' as const)
    if (result === 'failed') setActionError('The file was not saved. The disk may be full, or the file open in another program. Try another name or folder.')
    if (result === 'unread') setActionError('The notes could not be read, so nothing was saved. Please try again.')
    if (result === 'empty') setActionError('There is no text to save.')
    if (result === 'saved') setSavedKey('id' in scope ? scope.id : scope.day)
  }, [setActionError])
  /** The button says "Saved" for the eyes; this says it to a screen reader. */
  const savedStatus = (
    <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>
      {savedKey ? 'The file was saved.' : fileNews}
    </span>
  )

  const startConversation = useCallback(async () => {
    setActionError(null)
    try {
      if (!(await window.api.conversation.start())) setActionError('Something else is being recorded. Stop it first.')
    } catch (err) {
      console.error('[Whisperio] Conversation did not start:', err)
      setActionError('The recording did not start. Please try again.')
    }
  }, [])

  const statusIcon = (rec: RecordingEntry): { char: string; color: string } => {
    if (hasNoSpeech(rec)) return { char: '\u2013', color: theme.textMuted }
    switch (rec.status) {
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
        {savedStatus}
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
            onDeleteAudio={() => handleDeleteAudio(selectedRec.id)}
            onEditText={async (text, base, turn) => {
              const saved = await window.api.recordings.editText(selectedRec.id, text, base, turn).catch(() => null)
              if (saved) setRecordings((list) => list.map((r) => (r.id === saved.id ? saved : r)))
              return saved !== null
            }}
            categories={categories}
            onCategory={(id) => changeCategory(() => window.api.recordings.update(selectedRec.id, { category: id }))}
            onNewCategory={(label) => handleNewCategory(selectedRec.id, label)}
            onRemoveCategory={customCategories.some((c) => c.id === selectedRec.category)
              ? () => changeCategory(() => window.api.recordings.removeCategory(selectedRec.category!))
              : undefined}
            onSaveToFile={() => handleSaveToFile({ id: selectedRec.id })}
            savedToFile={savedKey === selectedRec.id}
            onReprocess={() => handleReprocess(selectedRec.id)}
            onReprocessWith={(engine) => handleReprocess(selectedRec.id, engine)}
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
            onCancelCleanup={() => void window.api.recordings.cancelCleanup(selectedRec.id)}
            onCleanup={(options) => handleCleanup(selectedRec.id, options)}
            onCopyCleaned={() => cleaned?.text && handleCopyCleaned(selectedRec.id, cleaned.text)}
          />
        </div>
      </div>
    )
  }

  const categoryCounts: Record<string, number> = {}
  for (const r of recordings) if (r.category) categoryCounts[r.category] = (categoryCounts[r.category] ?? 0) + 1
  // The last recording of the shown category may be gone: then everything is shown again.
  const shownCategory = category !== null && categoryCounts[category] ? category : null
  const shown = shownCategory === null ? recordings : recordings.filter((r) => r.category === shownCategory)
  const to = Math.min(span.to, shown.length)
  const from = Math.min(span.from, Math.max(0, to - ROWS)) // fewer are left than before
  const older = (): void => setSpan({ from, to: to + moreRows(to - from) })
  const newer = (): void => setSpan({ from: Math.max(0, from - moreRows(to - from)), to })
  /** Draws what a key is about to go to. True when it went there, because the recording it came from may not be drawn now. */
  const drawFor = (key: string, id: string): boolean => {
    if (!id.startsWith('recording-')) return false
    const jump = (next: typeof span, target: RecordingEntry): boolean => {
      flushSync(() => setSpan(next))
      document.getElementById(`recording-${target.id}`)?.focus()
      return true
    }
    if (key === 'End' && to < shown.length) return jump({ from: Math.max(0, shown.length - ROWS), to: shown.length }, shown[shown.length - 1])
    if (key === 'Home' && from > 0) return jump({ from: 0, to: ROWS }, shown[0])
    if (key === 'ArrowDown' && to < shown.length && id === `recording-${shown[to - 1]?.id}`) flushSync(older)
    else if (key === 'ArrowUp' && from > 0 && id === `recording-${shown[from]?.id}`) flushSync(newer)
    return false
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {savedStatus}
      {/* Toolbar */}
      <div style={s.toolbar}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: theme.text }}>{recordings.length} recording{recordings.length !== 1 ? 's' : ''}</span>
          {recordings.length > 0 && <span style={s.recordingCount}>Latest first. Click any row for details.</span>}
          {whereFiles && <span style={s.recordingCount}>{whereFiles}</span>}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <button
            onClick={isCapturing ? () => window.api.dictation.requestStop() : startConversation}
            disabled={!conversationAvailable && !isCapturing}
            data-testid="conversation-record-button"
            title={
              conversationAvailable || isCapturing
                ? isCapturing
                  ? 'Stop conversation recording'
                  : 'Start a new conversation recording'
                : 'Turn on a provider for conversations first'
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
          {isCapturing && (
            <button onClick={() => void window.api.conversation.pause(capturePausedAt === null)} style={s.toolbarButton}>
              {capturePausedAt === null ? 'Pause' : 'Resume'}
            </button>
          )}
          {takesFiles() && <TranscribeFile busy={fileShown !== null} where={whereFiles} onFile={(file) => void handleFile(file)} onError={setActionError} style={{ ...s.toolbarButton, opacity: fileShown ? 0.5 : 1 }} theme={theme} />}
          <button
            onClick={() => setNotepad((on) => !on)}
            aria-expanded={notepad}
            style={{ ...s.toolbarButton, ...(notepad ? { borderColor: theme.accent, color: theme.text } : {}) }}
            title="A page for every day, to write on"
          >
            Notepad
          </button>
          {recordings.length > 0 && (
            <button
              onClick={() => setWeek((w) => (w ? null : mondayOf(new Date())))}
              aria-expanded={week !== null}
              style={{ ...s.toolbarButton, ...(week ? { borderColor: theme.accent, color: theme.text } : {}) }}
              title="Numbers and a summary of a week"
            >
              Week
            </button>
          )}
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
              id="delete-all"
              onClick={handleDeleteAll}
              style={{
                ...s.toolbarButton,
                color: deleteAllConfirm ? theme.bg : theme.textSecondary,
                background: deleteAllConfirm ? theme.danger : theme.bgSecondary,
                borderColor: deleteAllConfirm ? theme.danger : theme.border
              }}
              title="Delete all recordings"
              onMouseEnter={(e) => {
                if (!deleteAllConfirm) {
                  e.currentTarget.style.background = tint(theme.danger, 15)
                  e.currentTarget.style.color = theme.danger
                  e.currentTarget.style.borderColor = theme.danger
                }
              }}
              onMouseLeave={(e) => {
                if (!deleteAllConfirm) {
                  e.currentTarget.style.background = theme.bgSecondary
                  e.currentTarget.style.color = theme.textSecondary
                  e.currentTarget.style.borderColor = theme.border
                }
              }}
            >
              {deleteAllConfirm ? 'Confirm?' : 'Delete All'}
            </button>
          )}
        </div>
      </div>

      {fileShown && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 20px', fontSize: 12, color: theme.textSecondary }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fileShown.cancelled ? 'Cancelling' : 'Transcribing'} {fileShown.name}…</span>
          {fileShown.id && !fileShown.cancelled && <button onClick={cancelFile} style={s.toolbarButton}>Cancel</button>}
        </div>
      )}

      {textShown && (
        <section aria-label={`Text of ${textShown.name}`} style={{ margin: '10px 14px', padding: '10px 12px', borderRadius: 8, border: `1px solid ${theme.border}`, background: theme.bgSecondary, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, color: theme.text }}>
          <div style={{ maxHeight: 240, overflowY: 'auto', whiteSpace: 'pre-wrap', userSelect: 'text' }} tabIndex={0}>{textShown.text}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button onClick={() => void handleCopy('file-text', textShown.text)} style={s.toolbarButton}>{copiedId === 'file-text' ? 'Copied' : 'Copy'}</button>
            <button onClick={() => { setFileText(null); document.getElementById('transcribe-file')?.focus() }} style={s.toolbarButton}>Close</button>
            <span style={{ fontSize: 12, color: theme.textMuted }}>{textShown.name}. You save no recordings, so this text is only here until you close it or transcribe another file.</span>
          </div>
        </section>
      )}

      {asking === 'all' && (
        <div style={{ margin: '10px 20px 4px' }}>
          <DeleteQuestion theme={theme} button={s.toolbarButton} what={`all ${recordings.length} recordings`} pages="the whole notepad" onDelete={(too) => void deleteAll(too).then(focusList)} onCancel={() => stopAsking('delete-all')} />
        </div>
      )}

      {!conversationAvailable && !isCapturing && (
        <div style={{ padding: '8px 20px', fontSize: 12, color: theme.textMuted }}>
          Conversations need ElevenLabs, OpenAI, Deepgram or AssemblyAI. Turn one on in Providers and add its key.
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
        <LockedHistory
          theme={theme}
          transient={historyTransient}
          unavailable={historyUnavailable}
          resetConfirm={resetConfirm}
          onTryAgain={handleTryAgain}
          onReset={handleResetLocked}
        />
      )}

      {/* Recordings list */}
      <div
        id="recordings-list"
        tabIndex={-1}
        onKeyDown={(e) => {
          const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
          if (plain && drawFor(e.key, (e.target as HTMLElement).id)) e.preventDefault()
          else walkRows(e)
        }}
        onScroll={(e) => {
          const { scrollTop, clientHeight, scrollHeight } = e.currentTarget
          if (to < shown.length && scrollHeight - scrollTop - clientHeight < 1500) older()
          else if (from > 0 && scrollTop < 1500) newer() // the browser keeps the place
        }}
        style={{ ...s.scrollArea, outline: 'none' }}
      >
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
          {!searchActive && notepad && <Notepad key={erased} theme={theme} button={s.toolbarButton} recordings={recordings} />}
          {!searchActive && week && (
            <WeekRecap
              theme={theme}
              button={s.toolbarButton}
              recordings={recordings}
              monday={week}
              onMove={(weeks) => setWeek(mondayOf(week, weeks))}
              aiOn={cleanupDefaults.cleanupEnabled}
              digest={digests[weekKey(week)]}
              state={summaries[weekKey(week)]}
              onRun={(agreed) => handleSummarize(weekKey(week), agreed)}
              onClose={() => {
                setSummary(weekKey(week))
                requestAnimationFrame(() => document.getElementById(`summarize-${weekKey(week)}`)?.focus())
              }}
              onRemove={() => handleRemoveSummary(weekKey(week))}
            />
          )}
          {!searchActive && <CategoryFilter theme={theme} categories={categories} counts={categoryCounts} value={shownCategory} onChange={setCategory} />}
          {roomFrom !== null && (
            <div role="status" data-testid="space-notice" style={{ margin: '14px 14px 0', padding: '8px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.5, color: theme.text, border: '1px solid var(--wsp-warning)' }}>
              The audio of your recordings takes {formatSize(recordings.reduce((sum, r) => sum + (r.size || 0), 0))}. Above {MAX_AUDIO_BYTES / 1024 ** 3} GB Whisperio deletes the oldest
              audio to make room, but not before {new Date(roomFrom).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. The
              texts stay. If you delete recordings you do not need, the old audio can stay too.
            </div>
          )}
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
          {!searchActive && from > 0 && (
            <button style={{ ...s.toolbarButton, alignSelf: 'center' }} onClick={newer}>Show newer recordings</button>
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
                {isCapturing ? (capturePausedAt === null ? 'Recording a conversation' : 'Paused, nothing is recorded') : 'No recordings yet'}
              </p>
              <p style={{ color: theme.textMuted, fontSize: '12px', marginTop: '4px', maxWidth: '260px', lineHeight: 1.5 }}>
                {isCapturing ? 'It appears here after you stop' : 'Recordings will appear here after you dictate'}
              </p>
            </div>
          ) : (
            // Recordings are already sorted latest-first (loadRecordings),
            // so a day header only needs to fire when the group key changes
            // relative to the previous row — no extra sort/grouping pass.
            (() => {
              const dayCounts = shown.reduce<Record<string, number>>((acc, r) => {
                const k = dayKeyOf(r.timestamp)
                acc[k] = (acc[k] ?? 0) + 1
                return acc
              }, {})
              const dayWithText = new Set(recordings.filter((r) => r.status === 'completed' && r.transcription?.trim()).map((r) => dayKeyOf(r.timestamp)))
              let lastDayKey: string | null = null

              return shown.slice(from, to).map((rec) => {
                const dayKey = dayKeyOf(rec.timestamp)
                const showDayHeader = dayKey !== lastDayKey
                lastDayKey = dayKey
                const dayConfirming = deleteDayConfirm[dayKey] ?? false

                return (
                  <Fragment key={rec.id}>
                    {showDayHeader && (
                      <div style={s.dayHeader} data-testid={`day-header-${dayKey}`}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <h2 style={s.dayHeaderDate}>{dayName(dayKey)}</h2>
                          <span style={s.recordingMeta}>{dayCounts[dayKey]} recording{dayCounts[dayKey] !== 1 ? 's' : ''}</span>
                        </div>
                        {/* They are about the whole day, and with a category chosen only a part of it is on the screen. */}
                        {shownCategory === null && <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                          {cleanupDefaults.cleanupEnabled && dayWithText.has(dayKey) && !digests[dayKey] && (
                            <button
                              id={`summarize-${dayKey}`}
                              onClick={() => handleSummarize(dayKey)}
                              disabled={summaries[dayKey]?.kind === 'busy'}
                              style={{ ...s.toolbarButton, padding: '4px 10px', fontSize: '11px' }}
                              title="A short summary of this day by your AI provider"
                            >
                              Summarize day
                            </button>
                          )}
                          <DayMenu
                            id={`day-menu-${dayKey}`}
                            theme={theme}
                            button={{ ...s.toolbarButton, padding: '4px 10px', fontSize: '11px' }}
                            day={dayName(dayKey)}
                            saved={savedKey === dayKey}
                            actions={[
                              ...(cleanupDefaults.cleanupEnabled && recordings.some((r) => r.status === 'completed' && r.transcription && !r.category && dayKeyOf(r.timestamp) === dayKey)
                                ? [{
                                    label: 'Sort with AI',
                                    title: 'Your AI provider gives a category to the recordings of this day that have none',
                                    disabled: summaries[dayKey]?.kind === 'busy',
                                    onPick: () => void handleSort(dayKey)
                                  }]
                                : []),
                              ...(dayWithText.has(dayKey)
                                ? [{ label: 'Save this day', title: "Save the text of this day's recordings to a file", onPick: () => void handleSaveToFile({ day: dayKey }) }]
                                : []),
                              { label: 'Delete this day', title: 'Delete all recordings from this day', danger: true, confirming: dayConfirming, onPick: () => void handleDeleteDay(dayKey) }
                            ]}
                          />
                        </div>}
                      </div>
                    )}
                    {showDayHeader && shownCategory === null && asking === dayKey && (
                      <DeleteQuestion
                        theme={theme}
                        button={s.toolbarButton}
                        what={`the ${dayCounts[dayKey]} recording${dayCounts[dayKey] !== 1 ? 's' : ''} of this day`}
                        pages="your notepad page from this day"
                        onDelete={(too) => void deleteDay(dayKey, too).then(focusList)}
                        onCancel={() => stopAsking(`day-menu-${dayKey}`)}
                      />
                    )}
                    {showDayHeader && shownCategory === null && (
                      <DaySummary
                        theme={theme}
                        button={s.toolbarButton}
                        digest={digests[dayKey]}
                        newer={digests[dayKey] ? recordings.filter((r) => r.status === 'completed' && r.transcription && dayKeyOf(r.timestamp) === dayKey && !digests[dayKey].from.includes(r.id)).length : 0}
                        changed={changedSince(digests[dayKey], recordings)}
                        state={summaries[dayKey]}
                        onRun={(job, agreed) => (job === 'sort' ? handleSort : handleSummarize)(dayKey, agreed)}
                        onClose={() => {
                          const state = summaries[dayKey]
                          const from = state?.kind === 'note' || (state?.kind === 'ask' && state.job === 'sort') ? 'day-menu' : 'summarize'
                          setSummary(dayKey)
                          requestAnimationFrame(() => document.getElementById(`${from}-${dayKey}`)?.focus())
                        }}
                        onRemove={() => handleRemoveSummary(dayKey)}
                      />
                    )}
                    <RecordingRow
                      theme={theme}
                      s={s}
                      rec={rec}
                      category={categories.find((c) => c.id === rec.category)}
                      statusIcon={statusIcon}
                      hovered={hoveredId === rec.id}
                      onHover={(on) => setHoveredId(on ? rec.id : null)}
                      onOpen={() => setSelectedId(rec.id)}
                      copied={copiedId === rec.id}
                      onCopy={(text) => handleCopy(rec.id, text)}
                      working={workingIds.includes(rec.id)}
                      onReprocess={() => handleReprocess(rec.id)}
                      deleteConfirm={deleteConfirmId === rec.id}
                      onDelete={async () => { if (await handleDelete(rec.id)) focusAfterDelete(rec.id) }}
                    />
                  </Fragment>
                )
              })
            })()
          )}
          {!searchActive && to < shown.length && (
            <button style={{ ...s.toolbarButton, alignSelf: 'center' }} onClick={older}>Show older recordings</button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Up and Down go from recording to recording, Home and End to the first and the last one. */
function walkRows(e: KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return // before looking for rows: this also hears every letter for the notepad
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('button[id^="recording-"]')]
  const at = rows.indexOf(e.target as HTMLElement)
  if (at < 0) return // on another button, or writing
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key]
  if (to === undefined) return
  e.preventDefault()
  rows[to]?.focus()
}

/* Standalone window wrapper (own title bar + full height). */
export function RecordingsPanel(): ReactElement {
  const { theme } = useTheme()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg }}>
      <TitleBar title="Whisperio Recordings" />
      <main style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
        <RecordingsView />
      </main>
    </div>
  )
}

/* --- Recording detail sub-page --- */
