import { blocksTyping, isMediaKey } from '../../shared/hotkey'
import { isHoldEffective } from './overlayHint'
import { globalShortcut, ipcMain, clipboard } from 'electron'
import {
  showOverlay,
  hideOverlay,
  ensureOverlayReady,
  broadcastToOverlays,
  sendToPrimaryOverlay,
  isRecorder,
  focusOverlay,
  unfocusOverlay,
  replaceRecorder
} from './overlayWindow'
import { autoPaste, captureTargetWindow, goBackTo, restoreTargetWindow, sendEnter } from './autoPaste'
import type { PasteTarget } from './pasteTarget'
import type { DictationContext } from '../context'
import { getRecordings } from '../recordingStore'
import { loadSettings } from '../settingsManager'
import { withoutKeyRepeat } from './keyRepeat'
import { watchKeyRelease, setKeyHoldNotifier } from './keyHold'
// COMMAND mode (v1.7): rewrite the clipboard per a spoken instruction instead
// of inserting the spoken words — reuses the same LLM candidate chain as
// transcript cleanup (buildCleanupCandidates/selectProvider), it just runs a
// different prompt (llm/prompts.ts's buildCommandMessages via
// postprocess.ts's rewriteSelection). transcribe.ts's NotConfiguredError
// (thrown when no LLM provider is reachable) is caught generically below and
// surfaced via handleCommandError — see that class's doc comment for why
// command mode can't just fail soft the way transcript cleanup does.
import { canTranscribe, rewriteClipboardForCommand } from '../transcribe'
import { cancelDictationRequest } from '../stt/cancel'
import { handleCommandError, notifyError, notifyInfo } from '../errorHandler'
import { createWatchdog, onTranscriptionActivity } from './watchdog'
import { guard, guardOn } from '../ipcValidation'
import { dropDraft, notePaused, recoverDraft, releaseDraft, startDraft } from '../recordingDrafts'
import { firstIsSaved, firstWhy, forgetSaved, holdAudio, keepWaiting, putBackUnsaved, releaseAudio, takeUnsaved, unsavedCount, type UnsavedAudio } from './unsaved'

setKeyHoldNotifier((title, body) => notifyInfo(title, body))

export type DictationState = 'idle' | 'recording' | 'transcribing' | 'pasting' | 'command'

// Try these hotkeys in order — first successful registration wins
const HOTKEY_CANDIDATES = [
  'Ctrl+Shift+Space',
  'Alt+Shift+Space',
  'Ctrl+Alt+D'
]

let activeHotkey: string | null = null
/** Does the same as a media key that is the dictation hotkey, see registerBackup(). */
let backupHotkey: string | null = null
let activeSendHotkey: string | null = null
let activeOutputHotkey: string | null = null
let activeCommandHotkey: string | null = null

let state: DictationState = 'idle'

/**
 * Monotonic id for the current dictation session. Incremented every time a new
 * recording starts AND every time a session is cancelled / force-reset / times
 * out. The id is handed to the renderer at deactivate and echoed back with the
 * transcription result; `handleResult` drops any result whose id no longer
 * matches — so a transcription that resolves AFTER the user gave up (force-reset
 * and moved to another window) can never auto-paste stale (possibly sensitive)
 * text into the wrong app.
 */
let currentSessionId = 0

/** Start a fresh session and return its id. */
function startSession(): number {
  next = null
  cancelHoldWatch()
  clearSessionFlags()
  return ++currentSessionId
}

/** Command mode waits for the AI. Ended together with the session. */
let rewriting: AbortController | null = null

/** Given up, by the person or by the watchdog: the request ends, nobody else gets the audio, a late result is dropped. */
function invalidateSession(): void {
  next = null
  endLive() // first: a cancel of the session itself has to be the last one (stt/cancel.ts)
  cancelDictationRequest(currentSessionId)
  rewriting?.abort()
  rewriting = null
  cancelHoldWatch()
  clearSessionFlags()
  currentSessionId++
}

/** Clear per-session flags; called by every start/reset/invalidate path. */
function clearSessionFlags(): void {
  live = null
  sendEnterForSession = null
  activeSessionIsCommand = false
}

/**
 * Hold-to-talk (settings.hotkeyMode === 'hold'): cancel fn of the active
 * key-release watcher, or null when not holding (toggle mode, or hold detection
 * unavailable on this platform -> plain toggle fallback).
 */
let holdCancel: (() => void) | null = null
/** True once the watcher gave up (macOS Input Monitoring heuristic): the session continues in toggle semantics. */
let holdDegraded = false
/** A hold shorter than this is treated as an accidental tap and cancelled. */
const MIN_HOLD_MS = 250
/** After a hold release, ignore presses this long: a queued auto-repeat press
 * must not be read as a tap that force-resets the transcription just started. */
const POST_RELEASE_IGNORE_MS = 300
let holdReleasedAt = 0

function cancelHoldWatch(): void {
  if (holdCancel) {
    holdCancel()
    holdCancel = null
  }
  holdDegraded = false
}

/** Session id for which Enter must be pressed after pasting (dictate-and-send),
 * or null. Bound to a session id so a stale flag can never apply to a later one. */
let sendEnterForSession: number | null = null

/** When true, the in-flight session was started via the COMMAND hotkey — its
 * transcript is a spoken REWRITE INSTRUCTION for the clipboard, not text to
 * insert. Read (and reset) by handleResult() below, set by activateCommand(). */
let activeSessionIsCommand = false

/** Safety timer — resets from 'transcribing' if no result comes back */
// Watchdog (not a fixed timer): transcribe.ts notes activity as each provider
// attempt / cleanup starts, which extends the idle window; an absolute cap
// still bounds the total. See watchdog.ts.
const transcribeWatchdog = createWatchdog({
  onFire: (reason) => {
    if (state !== 'transcribing') return
    console.error(`[Whisperio] Transcription watchdog fired (${reason}) — force-resetting to idle`)
    const waits = audioFailed(currentSessionId, 'It took too long')
    // Invalidate so a result that arrives after this is dropped
    // rather than auto-pasted into whatever now has focus.
    invalidateSession()
    unregisterEscape()
    setState('idle')
    hideBar()
    restoreTargetWindow()
    notifyInfo('Whisperio', `Transcription took too long and was cancelled${waits === 'unsaved' ? '. The recording is not saved. Choose Try again or Save on the bar.' : waits ? '. The recording is kept in Recordings.' : ''}`)
  }
})
onTranscriptionActivity(() => {
  if (state === 'transcribing') transcribeWatchdog.touch()
})

export function getState(): DictationState {
  return state
}

/** What the open microphone is for. Null when nothing is being recorded. */
type CaptureKind = 'dictation' | 'command' | 'output' | 'conversation'
let capture: {
  kind: CaptureKind
  sessionId: number
  startedAt: number
  /** The window the user was in when it started. */
  target: PasteTarget | null
  /** "Always press Enter" is on, and so far only the user's own keys and clicks ran this dictation. */
  alwaysSend: boolean
  /** How long it was, once it has ended. */
  seconds?: number
  /** Milliseconds of the pauses that are over. */
  pausedMs?: number
  /** When the pause that is on began. */
  pausedAt?: number
} | null = null

/**
 * A dictation whose text is pasted while the person still speaks. The recording window cuts it at the pauses and sends one
 * piece after the other (acceptPiece). Everything that is not in the window at the end is pasted then.
 */
interface Live {
  sessionId: number
  target: PasteTarget
  /** The text of the pieces, in the order in which they were spoken. */
  texts: string[]
  /** So many of them are in the window. */
  pasted: number
  /** The window did not take one, for example a password field. The rest waits for the end. */
  blocked: boolean
  /** Who got the audio of the pieces. */
  places: string[]
  /** The same for all pieces, looked up once. */
  context?: DictationContext | null
  /** One paste after the other. */
  chain: Promise<void>
  /** Fails when no more pieces are taken. */
  over: Promise<never>
  end: () => void
}
let live: Live | null = null

function newLive(sessionId: number, target: PasteTarget): Live {
  let end = (): void => {}
  const over = new Promise<never>((_, reject) => { end = () => reject(new Error('This dictation is over.')) })
  over.catch(() => {}) // nobody may be waiting for it
  return { sessionId, target, texts: [], pasted: 0, blocked: false, places: [], chain: Promise.resolve(), over, end }
}

/** No more pieces: one that is on its way is stopped, and its audio is sent again with the rest. */
function endLive(): void {
  if (!live) return
  cancelDictationRequest(-live.sessionId)
  live.end()
}

/** What the pieces of this session gave so far. Null when it is an ordinary one. */
export const saidLive = (sessionId: number | undefined): { text: string; places: string[] } | null =>
  live && live.sessionId === sessionId ? { text: live.texts.join(' '), places: [...live.places] } : null

/**
 * One piece of a running dictation. Gives its text once it is taken: from then on it will be pasted here. In every other
 * case this fails, and the audio stays with the window that recorded it.
 */
export async function acceptPiece(
  sessionId: number,
  transcribe: (piece: { cancelKey: number; onAsk: (place: string) => void; context: (look: () => Promise<DictationContext | null>) => Promise<DictationContext | null> }) => Promise<string>
): Promise<string> {
  const mine = live
  const goesOn = (): boolean => live === mine && sessionId === currentSessionId && state === 'recording'
  if (!mine || mine.sessionId !== sessionId || !goesOn()) throw new Error('This dictation is over.')
  const text = (await Promise.race([mine.over, transcribe({
    cancelKey: -sessionId, // not the session itself: its last part is still to come
    onAsk: (place) => { if (!mine.places.includes(place)) mine.places.push(place) },
    context: async (look) => (mine.context === undefined ? (mine.context = await look()) : mine.context)
  })])).trim()
  if (!goesOn()) throw new Error('This dictation is over.')
  if (text) {
    mine.texts.push(text)
    pasteLive(mine)
  }
  return text
}

/** Only while the person is in the window where they started. Nobody is pulled back in the middle of something else. */
function pasteLive(mine: Live): void {
  const session = mine.sessionId
  const over = (): boolean => session !== currentSessionId || state !== 'recording'
  const isThere = (): boolean => {
    const now = captureTargetWindow()
    return now?.hwnd === mine.target.hwnd && now.pid === mine.target.pid
  }
  mine.chain = mine.chain.then(async () => {
    const upTo = mine.texts.length
    if (over() || mine.blocked || mine.pasted === upTo || !isThere()) return
    const text = `${mine.texts.slice(mine.pasted, upTo).join(' ')} `
    if (await autoPaste(text, { target: mine.target, onlyInTarget: true, stayInFront: true, cancelled: over })) mine.pasted = upTo
    else if (!over() && isThere()) mine.blocked = true
  }).catch((err) => console.error('[Whisperio] A piece was not pasted:', err instanceof Error ? err.name : 'Error'))
}

/** Told when a dictation ended without a last request, because all of it was said already. */
let onAllSaid: ((text: string, places: string[], seconds: number) => void) | null = null
export function setAllSaidListener(listener: NonNullable<typeof onAllSaid>): void {
  onAllSaid = listener
}

/** The two states in which the overlay holds an open audio stream. */
const isCapturing = (s: DictationState): boolean => s === 'recording' || s === 'command'
const isConversation = (): boolean => isCapturing(state) && capture?.kind === 'conversation'

/** `startedAt` is moved by the pauses, so that the time since then is the length of the recording. */
export interface ConversationState { active: boolean; startedAt: number | null; pausedAt?: number }
let onConversationChange: ((s: ConversationState) => void) | null = null
export function setConversationListener(listener: (s: ConversationState) => void): void {
  onConversationChange = listener
}
export function getConversationState(): ConversationState {
  if (!isConversation()) return { active: false, startedAt: null }
  const { startedAt, pausedMs = 0, pausedAt } = capture!
  return { active: true, startedAt: startedAt + pausedMs, ...(pausedAt ? { pausedAt } : {}) }
}

/**
 * A session whose microphone is still closed. It opens when the recording window reports that
 * the bar with Stop is painted (guardedBarShown). Behind a full-screen program the system paints
 * nothing: then it opens FRAME_TIMEOUT_MS after the page at least has the bar (guardedBarReady),
 * and a sound tells what the bar cannot. Without the page it never opens.
 */
let opening: { sessionId: number; kind: CaptureKind; ready: boolean; timer: ReturnType<typeof setTimeout> } | null = null
const PAGE_TIMEOUT_MS = 1000
const FRAME_TIMEOUT_MS = 300
let barMissed = 0
let micLive = false
let overlayInfo: Record<string, unknown> | null = null

/** Whether the user can see the bar of the current recording, as far as the window knows. */
let barSeen = true
let startWasHeard = false
/** X11 keeps giving frames to a covered window, so on Linux a painted bar does not prove that anyone sees it. */
const framesProveBarSeen = (): boolean => process.platform !== 'linux'
function cue(kind: 'start' | 'end'): void {
  if (loadSettings().recordingSounds !== false) sendToPrimaryOverlay('dictation:cue', kind)
}

let onMicSign: ((on: boolean) => void) | null = null
let micSign = false
/** Told when a microphone opens and when it is closed again, however the bar is doing. */
export function setMicSignListener(listener: (on: boolean) => void): void {
  onMicSign = listener
}
function updateMicSign(): void {
  const on = micLive || (isCapturing(state) && !opening)
  if (on === micSign) return
  micSign = on
  onMicSign?.(on)
}

function openMicrophone(seen: boolean): void {
  if (!opening) return
  const { kind, sessionId } = opening
  stopOpening()
  barMissed = 0
  barSeen = seen
  startWasHeard = !seen || !framesProveBarSeen()
  updateMicSign() // before the microphone, never after it
  if (startWasHeard) cue('start')
  // Only the primary overlay records audio; all overlays show visual state
  if (kind === 'conversation') sendToPrimaryOverlay('dictation:activate-conversation', sessionId)
  else if (kind === 'output') sendToPrimaryOverlay('dictation:activate-output', sessionId)
  else sendToPrimaryOverlay('dictation:activate', sessionId, ...(live ? [true] : []))
}

function stopOpening(): void {
  if (opening) clearTimeout(opening.timer)
  opening = null
}

function barDidNotShow(): void {
  console.error('[Whisperio] The recording bar did not show up in time. The microphone stays closed.')
  endWithoutRecording()
  notifyInfo('Recording did not start', 'The recording bar could not be shown, so the microphone stayed off. Try again.')
  if (++barMissed < 2) return
  barMissed = 0
  replaceRecorder()
}

/** The microphone never opened, so there is nothing to keep or to transcribe. */
function endWithoutRecording(): void {
  invalidateSession()
  unregisterEscape()
  setState('idle')
  hideBar()
  restoreTargetWindow()
}

/**
 * Audio without a copy in the history (see unsaved.ts). main/index.ts hands it over before it is sent and says how that
 * ended. A spoken command is worth nothing on its own. Returns whether it will wait on the bar when it fails.
 */
export function holdUnsavedAudio(sessionId: number, clip: UnsavedAudio): boolean {
  if (sessionId !== currentSessionId || !capture || capture.kind === 'command' || capture.kind === 'conversation') return false
  clip.seconds ||= capture.seconds ?? 0 // a second try has it already
  holdAudio(sessionId, clip)
  return true
}

/** No text, and `why` in a few words for the bar. After a cancel the session is over, and with it the audio: that is what was asked for. Says whether it waits now, and whether the history has it. */
export function audioFailed(sessionId: number, why?: string): ReturnType<typeof keepWaiting> {
  if (sessionId !== currentSessionId || !capture) {
    releaseAudio(sessionId)
    return false
  }
  const kind = capture.kind === 'output' ? 'output' : 'dictation'
  const waits = keepWaiting(sessionId, { kind, target: capture.target }, why)
  if (waits) tellUnsaved()
  return waits
}

export interface UnsavedActions {
  /** Sends it again and gives the text. Holds the audio like the first time. */
  transcribe: (clip: UnsavedAudio, sessionId: number) => Promise<string>
  /** Puts it into the history. False when that did not work. */
  save: (clip: UnsavedAudio) => Promise<boolean>
  /** One from the history that was deleted there, or has a text by now. */
  outdated?: (clip: UnsavedAudio) => boolean
}
let unsavedActions: UnsavedActions | null = null
export function setUnsavedActions(actions: UnsavedActions): void {
  unsavedActions = actions
}

function tellUnsaved(): void {
  broadcastToOverlays('dictation:waiting-saved', firstIsSaved())
  broadcastToOverlays('dictation:waiting-why', firstWhy())
  broadcastToOverlays('dictation:unsaved', unsavedCount())
  updateBarKey()
}

/** Brings the keyboard to the bar, or does what "Undo" there does. Only while something waits there; the rest of the time other programs have these keys. */
const BAR_KEYS = ['Ctrl+Alt+Enter', 'Alt+Shift+Enter']
let barKey: string | null = null
/** The keyboard is on the bar. `from` is the window the person was in, where the system says. */
let choosing: { from: PasteTarget | null } | null = null

function dropBarKey(): void {
  if (!barKey) return
  globalShortcut.unregister(barKey)
  barKey = null
  broadcastToOverlays('dictation:bar-key', null)
}

function updateBarKey(): void {
  if (state !== 'idle' || (unsavedCount() === 0 && !undo)) return dropBarKey()
  if (barKey) return
  barKey = BAR_KEYS.find((key) => !globalShortcut.isRegistered(key) && globalShortcut.register(key, barKeyPressed)) ?? null
  if (barKey) broadcastToOverlays('dictation:bar-key', barKey)
}

/** "Undo" is there for six seconds, too short to go to it first. */
const barKeyPressed = (): void => (undo ? undoCancel() : chooseOnBar())

function chooseOnBar(): void {
  if (state !== 'idle' || unsavedCount() === 0) return
  clearPasted()
  // Time to read and to move: the half minute starts again afterwards.
  if (savedTimer) clearTimeout(savedTimer)
  savedTimer = null
  const from = captureTargetWindow()
  if (from || !choosing) choosing = { from } // pressed again, the bar itself is in front
  focusOverlay('dictation:choose')
}

/** `back` = return to where the person was; not when they have gone somewhere else themselves. */
function leaveBar(back: boolean): void {
  const left = choosing
  choosing = null
  if (!left) return
  if (back && !(left.from && goBackTo(left.from))) {
    unfocusOverlay()
    if (state !== 'idle') showOverlay()
  }
  if (state === 'idle' && !pastedTimer) hideBar()
}
const guardedLeaveBar = guardOn((_event, back: unknown) => leaveBar(back === true))

/** How long the bar offers a second try for a recording that is in the history anyway. */
const SAVED_WAITS_MS = 30_000
let savedTimer: ReturnType<typeof setTimeout> | null = null

/** A dictation ended with Escape can be brought back this long. Until then the recording window has it, in memory only. */
const UNDO_MS = 6000
/** Less than this is not worth a question. */
const UNDO_FROM_SECONDS = 2
let undo: { kind: 'dictation' | 'output'; target: PasteTarget | null; seconds: number; live: Live | null; timer: ReturnType<typeof setTimeout> } | null = null

/** Closes the microphone like every cancel, but lets the recording window keep what it has. */
function offerUndo(): void {
  if (!isCapturing(state) || opening || !micLive || !capture || (capture.kind !== 'dictation' && capture.kind !== 'output')) return
  const seconds = (Date.now() - capture.startedAt) / 1000
  if (seconds < UNDO_FROM_SECONDS) return
  forgetUndo()
  sendToPrimaryOverlay('dictation:set-aside')
  undo = { kind: capture.kind, target: capture.target, seconds, live, timer: setTimeout(forgetUndo, UNDO_MS) }
  broadcastToOverlays('dictation:undo-offer', live && live.texts.length > 0 ? 'rest' : true)
}

function takeUndo(): typeof undo {
  const taken = undo
  if (!taken) return null
  clearTimeout(taken.timer)
  undo = null
  broadcastToOverlays('dictation:undo-offer', false)
  updateBarKey()
  return taken
}

/** Too late, or something new begins: the recording is gone for good. */
function forgetUndo(): void {
  if (!takeUndo()) return
  sendToPrimaryOverlay('dictation:forget')
  if (state === 'idle' && !pastedTimer) hideBar()
}

/** As if the recording had been stopped, not cancelled. */
function undoCancel(): void {
  const taken = state === 'idle' ? takeUndo() : null
  if (!taken) return
  const sessionId = startSession()
  if (taken.live) {
    live = taken.live // the same one: a paste that was on its way still counts there
    live.sessionId = sessionId
  }
  secondTry = sessionId // some time has passed: the text goes only into the window where it began, and without Enter
  capture = { kind: taken.kind, sessionId, startedAt: Date.now(), target: taken.target, alwaysSend: false, seconds: taken.seconds }
  setState('transcribing')
  overlayInfo = { sourceName: 'Microphone', stopHotkey: '', recordingType: taken.kind === 'output' ? 'output' : 'input' }
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
  showOverlay()
  sendToPrimaryOverlay('dictation:undo', sessionId)
}
const guardedUndo = guardOn(undoCancel)

/** How long the bar says that there is no provider yet. */
const SETUP_MS = 6000
let setupTimer: ReturnType<typeof setTimeout> | null = null
/** On the bar too: notifications can be switched off, and then the hotkey would seem to do nothing. */
async function askForSetup(): Promise<void> {
  if (!(await ensureOverlayReady()) || state !== 'idle') return
  if (setupTimer) clearTimeout(setupTimer)
  setupTimer = setTimeout(setupSeen, SETUP_MS)
  broadcastToOverlays('dictation:needs-setup', true)
  showOverlay()
}
export function setupSeen(): void {
  if (!setupTimer) return
  clearTimeout(setupTimer)
  setupTimer = null
  broadcastToOverlays('dictation:needs-setup', false)
  if (state === 'idle' && !pastedTimer) hideBar()
}

/** The bar goes away, unless a dictation without text still waits there for a decision. */
function hideBar(): void {
  if (savedTimer) clearTimeout(savedTimer)
  savedTimer = null
  if (state !== 'idle' || (unsavedCount() === 0 && !undo && !setupTimer)) return hideOverlay()
  if (firstIsSaved() && !choosing) savedTimer = setTimeout(() => { if (forgetSaved()) refreshUnsaved() }, SAVED_WAITS_MS)
  tellUnsaved()
  showOverlay()
}

/** The session of a second try. Cancel ends the try, not the recording. */
let secondTry = -1

async function retryUnsaved(): Promise<void> {
  const clip = unsavedActions && state === 'idle' ? takeUnsaved() : undefined
  if (!clip) return
  if (clip.recordingId && unsavedActions!.outdated?.(clip)) return refreshUnsaved()
  const sessionId = startSession()
  secondTry = sessionId
  // Enter is never pressed here: a while has passed since it was asked for.
  capture = { kind: clip.kind, sessionId, startedAt: Date.now(), target: clip.target, alwaysSend: false }
  tellUnsaved()
  setState('transcribing')
  overlayInfo = { sourceName: 'Microphone', stopHotkey: '', recordingType: clip.kind === 'output' ? 'output' : 'input' }
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
  showOverlay()
  let text = ''
  let failed = false
  try {
    text = await unsavedActions!.transcribe(clip, sessionId)
  } catch {
    failed = true // the person has been told, and the audio waits again
  }
  await handleResult(null, text, sessionId, failed ? undefined : 'nothing')
}

async function saveUnsaved(): Promise<void> {
  const clip = unsavedActions && !firstIsSaved() ? takeUnsaved() : undefined
  if (!clip) return
  if (await unsavedActions!.save(clip).catch(() => false)) dropDraft(clip.recordedIn!)
  else putBackUnsaved(clip)
  refreshUnsaved()
}

function refreshUnsaved(): void {
  tellUnsaved()
  if (state === 'idle' && !pastedTimer) hideBar()
}

/** The buttons on the bar. */
const guardedUnsaved = guardOn((_event, action: unknown) => {
  if (action === 'retry') void retryUnsaved()
  else if (action === 'save') void saveUnsaved()
  else if (action === 'discard') {
    const clip = takeUnsaved()
    if (clip && !clip.recordingId) dropDraft(clip.recordedIn!)
    refreshUnsaved()
  }
})

/** How long the "Pasted" confirmation stays on screen. */
const PASTED_MS = 1200
let pastedTimer: ReturnType<typeof setTimeout> | null = null
function clearPasted(): void {
  if (!pastedTimer) return
  clearTimeout(pastedTimer)
  pastedTimer = null
  broadcastToOverlays('dictation:pasted', null)
  broadcastToOverlays('dictation:note', null)
}
/** On the bar too: notifications can be switched off, and then nothing seems to have happened. */
const NOTE_MS = 3000
function showNote(note: string): void {
  clearPasted()
  broadcastToOverlays('dictation:note', note)
  showOverlay()
  pastedTimer = setTimeout(() => {
    clearPasted()
    hideBar()
  }, NOTE_MS)
}
function showPasted(text: string): void {
  broadcastToOverlays('dictation:pasted', text.split(/\s+/).length)
  showOverlay()
  pastedTimer = setTimeout(() => {
    clearPasted()
    hideBar()
  }, PASTED_MS)
}

/**
 * The only place that changes the state, so the rule "an open microphone is visible" is kept here:
 * leaving a capturing state any other way than by transcribing closes the microphone.
 */
function setState(newState: DictationState): void {
  console.log(`[Whisperio] State: ${state} → ${newState}`)
  const wasConversation = isConversation()
  const wasOpen = isCapturing(state) && !opening
  const abandoned = isCapturing(state) && !isCapturing(newState) && newState !== 'transcribing'
  state = newState
  if (!isCapturing(newState)) stopOpening()
  if (newState !== 'idle') {
    clearPasted()
    setupSeen()
  }
  broadcastToOverlays('dictation:state-changed', newState)
  if (abandoned) {
    sendToPrimaryOverlay('dictation:cancel')
    if (capture) dropDraft(capture.sessionId)
  }
  if (newState === 'idle') {
    capture = null
    overlayInfo = null
  }
  if (wasOpen && !isCapturing(newState) && (startWasHeard || !barSeen)) cue('end')
  updateMicSign()
  if (wasConversation !== isConversation()) onConversationChange?.(getConversationState())
  updateBarKey()

  // Start/clear watchdog for transcribing state
  transcribeWatchdog.stop()
  if (newState === 'transcribing') transcribeWatchdog.start()
}

/** Open the microphone for one session. Every kind of recording starts here. False = something else is running. */
async function beginCapture(
  kind: CaptureKind,
  stopHotkey: string | null,
  { byHotkey = false, send = false } = {}
): Promise<boolean> {
  // Say it before the user talks to nobody. (Conversations check their own providers.)
  if (kind !== 'conversation' && !canTranscribe()) {
    notifyError('Set up a provider first', 'Whisperio needs an API key or a local model to turn speech into text. Click to choose one.')
    await askForSetup()
    return false
  }
  leaveBar(true) // the text belongs to the window behind the bar
  const target = captureTargetWindow()
  const overlay = await ensureOverlayReady()
  if (!overlay) {
    console.error('[Whisperio] Overlay window not available — cannot record')
    return false
  }
  // A second press while the overlay was getting ready: the first one owns the microphone.
  if (state !== 'idle') return false
  const sessionId = startSession()
  forgetUndo()
  if (forgetSaved()) tellUnsaved()
  const settings = loadSettings()
  const alwaysSend = kind === 'dictation' && byHotkey && !!target && settings.dictateAlwaysSends === true
  capture = { kind, sessionId, startedAt: Date.now(), target, alwaysSend }
  // Conversations are always kept; dictations only when the user keeps recordings.
  if (kind === 'conversation' || settings.saveRecordings) {
    startDraft(sessionId, kind === 'conversation' ? 'conversation' : 'dictation', settings.providerChain?.[0] ?? settings.sttProvider)
  }
  // While a key is held down, a paste would become another shortcut.
  if (kind === 'dictation' && target && settings.livePaste === true && settings.hotkeyMode !== 'hold') live = newLive(sessionId, target)
  activeSessionIsCommand = kind === 'command'
  opening = { sessionId, kind, ready: false, timer: setTimeout(barDidNotShow, PAGE_TIMEOUT_MS) }
  setState(kind === 'command' ? 'command' : 'recording')
  // Escape cancels a dictation. A conversation can last an hour while the user works
  // in other programs, so there Escape must keep its usual meaning.
  const canCancel = kind !== 'conversation' && (globalShortcut.isRegistered('Escape') || globalShortcut.register('Escape', cancel))
  overlayInfo = {
    sessionId,
    // The real name follows once the microphone is open (guardedMicLive).
    sourceName: kind === 'output' ? 'System audio' : 'Microphone',
    stopHotkey: stopHotkey ?? '',
    canCancel,
    sends: send || alwaysSend,
    hold: kind === 'dictation' && isHoldEffective(settings.hotkeyMode, process.platform) && !isMediaKey(activeHotkey),
    recordingType: kind === 'output' ? 'output' : 'input',
    conversation: kind === 'conversation',
    command: kind === 'command',
    ...(live ? { live: true } : {})
  }
  showOverlay()
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
  return true
}

/** Stop recording and hand the audio on. */
function stopCapture(): void {
  if (!isCapturing(state)) return
  if (opening) return endWithoutRecording()
  cancelHoldWatch()
  if (!activeSessionIsCommand) unregisterEscape() // a command can be cancelled until its answer is there
  if (capture) capture.seconds = (Date.now() - capture.startedAt) / 1000
  endLive()
  setState('transcribing')
  // Tag the result the renderer is about to produce with this session id.
  sendToPrimaryOverlay('dictation:deactivate', currentSessionId)
}

/** Give up on the current session so the user can start again. */
function forceReset(): void {
  if (isConversation()) return stopCapture() // the audio is the point: keep it
  console.warn(`[Whisperio] Force-resetting from "${state}" state`)
  // Another hotkey is not Escape: nobody asked to throw this dictation away. (A spoken command is
  // worth nothing on its own.) Without "Save recordings" there is no copy to keep.
  if (isCapturing(state) && capture && capture.kind !== 'command') keepInHistory(capture.sessionId)
  // Invalidate so the abandoned transcription's result is dropped, not pasted.
  invalidateSession()
  unregisterEscape()
  setState('idle')
  hideBar()
  restoreTargetWindow()
}

/** Something threw while starting or stopping. */
function resetAfterError(where: string, err: unknown): void {
  console.error(`[Whisperio] Error in ${where}:`, err)
  invalidateSession()
  unregisterEscape()
  setState('idle')
  hideBar()
}

export async function startConversation(): Promise<boolean> {
  if (state !== 'idle') return false
  try {
    return await beginCapture('conversation', backupHotkey ?? activeHotkey)
  } catch (err) {
    resetAfterError('startConversation()', err)
    return false
  }
}

/** The Stop button on the bar and in the recordings window. */
export function stopRecording(): void {
  stopCapture()
}

/** Nothing is recorded during a pause. The microphone stays with the app, switched off, so that going on cannot fail. */
export function pauseConversation(on: boolean): void {
  if (!isConversation() || opening || !capture || on === (capture.pausedAt !== undefined)) return
  const now = Date.now()
  if (on) capture.pausedAt = now
  else {
    capture.pausedMs = (capture.pausedMs ?? 0) + now - capture.pausedAt!
    capture.pausedAt = undefined
    notePaused(capture.sessionId, capture.pausedMs)
  }
  sendToPrimaryOverlay('dictation:pause', on)
  overlayInfo = { ...overlayInfo, paused: on }
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
  onConversationChange?.(getConversationState())
}

let onRecovered: (() => void) | null = null
/** Runs when an interrupted recording was moved to the history. */
export function setRecoveredListener(listener: () => void): void {
  onRecovered = listener
}

function keepInHistory(sessionId: number): void {
  capture = null // so that setState does not throw the audio away
  void recoverDraft(sessionId).then((saved) => { if (saved) onRecovered?.() })
}

/** The window that was recording is gone, and the microphone with it. Keep what it recorded. */
export function recorderGone(): void {
  micLive = false
  takeUndo() // the window had it
  updateMicSign()
  // Maybe that was the only bar.
  const bringBack = (): void => void ensureOverlayReady().then(refreshUnsaved)
  if (state === 'idle' || !capture) return unsavedCount() > 0 ? bringBack() : undefined
  audioFailed(capture.sessionId)
  keepInHistory(capture.sessionId)
  invalidateSession()
  unregisterEscape()
  setState('idle')
  if (unsavedCount() > 0) bringBack()
  else hideBar()
}

/** Presses closer together than this are one: a double tap by accident, or a key that is held down and repeats. */
const ONE_PRESS_MS = 400
/** How long the question stays, and how long a second press counts as the answer. */
const ASK_MS = 3000
/** A key that is held down repeats within this time; a person who pressed twice does not. */
const REPEAT_MS = 200
/** After giving up, the key may still be held down. It must not start a new recording. */
const AFTER_GIVING_UP_MS = 700
let lastPressAt = 0
let asked = { session: -1, at: 0 }
let givingUp: ReturnType<typeof setTimeout> | null = null
let gaveUp = false

/** Milliseconds since the press before this one, or since the key was let go in hold-to-talk. */
function notePress(now: number): number {
  const gap = now - Math.max(lastPressAt, holdReleasedAt)
  lastPressAt = now
  return gap
}

/** The microphone is closed and the text is not there yet. */
const isBusy = (): boolean => state === 'transcribing' || state === 'pasting'

/** Pressed while the text was being pasted: it starts as soon as that is done. */
let next: (() => void) | null = null
function startNext(): void {
  const start = next
  next = null
  start?.()
}

/**
 * A hotkey while the text is being made or pasted. One press must not lose the text, so it only asks. Once the text is being
 * pasted there is nothing to ask: the person sees it already and goes on. `again` is the same press once more.
 */
function pressedWhileBusy(gap: number, now: number, again: () => void): void {
  if (givingUp) {
    clearTimeout(givingUp) // it repeats, so it is held down
    givingUp = null
    return
  }
  if (gap < ONE_PRESS_MS) return
  const session = currentSessionId
  if (state === 'pasting') next = again
  if (asked.session === session && now - asked.at <= ASK_MS) {
    givingUp = setTimeout(() => {
      givingUp = null
      if (session !== currentSessionId || !isBusy()) return
      console.warn(`[Whisperio] Given up in "${state}" state`)
      gaveUp = true
      cancel()
    }, REPEAT_MS)
    return
  }
  asked = { session, at: now }
  if (state === 'pasting') return
  broadcastToOverlays('dictation:overlay-info', { notice: 'Still transcribing. Press again to cancel.' })
  setTimeout(() => {
    if (asked.session === session && asked.at === now) broadcastToOverlays('dictation:overlay-info', { notice: null })
  }, ASK_MS)
}

/** True for the repeats of a key that has just cancelled. */
function stillHeldAfterGivingUp(gap: number): boolean {
  if (!gaveUp || state !== 'idle') return false
  if (gap < AFTER_GIVING_UP_MS) return true
  gaveUp = false
  return false
}

async function activate(): Promise<void> {
  await activateWith(activeHotkey)
}
async function activateBackup(): Promise<void> {
  await activateWith(backupHotkey)
}

/** Start the release watcher for hold mode; falls back to toggle if unavailable. */
function startHoldWatch(accel: string | null, pressedAt: number): void {
  // With a media key nobody can see that it is let go, and its backup works the same way.
  if (!accel || isMediaKey(activeHotkey) || loadSettings().hotkeyMode !== 'hold') return
  const sessionId = currentSessionId
  holdDegraded = false
  const cancelFn = watchKeyRelease(
    accel,
    () => {
      holdCancel = null
      if (state !== 'recording' || sessionId !== currentSessionId) return
      if (Date.now() - pressedAt < MIN_HOLD_MS) {
        console.log('[Whisperio] Hold shorter than minimum — treating as accidental tap, cancelling')
        cancel()
        return
      }
      holdReleasedAt = Date.now()
      stopCapture()
    },
    {
      // Hold detection judged unreliable (macOS): keep recording, next press stops
      // (toggle semantics), and tell the overlays to show the toggle hint.
      onFallback: () => {
        if (state !== 'recording' || sessionId !== currentSessionId) return
        holdDegraded = true
        overlayInfo = { ...overlayInfo, hold: false }
        broadcastToOverlays('dictation:overlay-info', overlayInfo)
      }
    }
  )
  holdCancel = cancelFn
}

async function activateWith(accel: string | null, sendEnter = false): Promise<void> {
  try {
    const pressedAt = Date.now()
    const gap = notePress(pressedAt)
    if (accel !== null && stillHeldAfterGivingUp(gap)) return
    console.log(`[Whisperio] Hotkey pressed — current state: ${state}`)
    // Hold mode: auto-repeated press callbacks while the key is held must not
    // act as a second tap — the release watcher ends the recording.
    if (holdCancel && !holdDegraded && state === 'recording') return
    if (state === 'transcribing' && holdReleasedAt && pressedAt - holdReleasedAt < POST_RELEASE_IGNORE_MS) return
    if (state === 'idle') {
      if (!(await beginCapture('dictation', backupHotkey ?? activeHotkey, { byHotkey: accel !== null, send: sendEnter }))) return
      if (sendEnter) sendEnterForSession = currentSessionId
      startHoldWatch(accel, pressedAt)
    } else if (state === 'recording') {
      if (sendEnter) sendEnterForSession = currentSessionId
      if (accel === null && capture) capture.alwaysSend = false // ended by a link or a command line
      stopCapture()
    } else if (isBusy()) {
      pressedWhileBusy(gap, pressedAt, () => void activateWith(accel, sendEnter))
    } else {
      forceReset()
    }
  } catch (err) {
    resetAfterError('activate()', err)
  }
}

async function activateAndSend(): Promise<void> {
  await activateWith(activeSendHotkey, true)
}

async function activateOutput(): Promise<void> {
  try {
    console.log(`[Whisperio] Output hotkey pressed — current state: ${state}`)
    const pressedAt = Date.now()
    const gap = notePress(pressedAt)
    if (stillHeldAfterGivingUp(gap)) return
    if (state === 'idle') await beginCapture('output', activeOutputHotkey)
    else if (state === 'recording') stopCapture()
    else if (isBusy()) pressedWhileBusy(gap, pressedAt, () => void activateOutput())
    else forceReset()
  } catch (err) {
    resetAfterError('activateOutput()', err)
  }
}

/**
 * COMMAND mode (v1.7): a dedicated hotkey (settings.commandHotkey) that
 * records a spoken INSTRUCTION and rewrites the current clipboard text with
 * it, instead of inserting the spoken words the way activate()/
 * activateAndSend() do. Shares the exact same recording pipeline as normal
 * dictation — 'dictation:activate' triggers the renderer's regular mic
 * capture, and 'dictation:deactivate' + 'dictation:result' hand the
 * transcript back the same way — only the STATE (`'command'` instead of
 * `'recording'`) and what handleResult() does with the transcript differ.
 */
async function activateCommand(): Promise<void> {
  try {
    console.log(`[Whisperio] Command hotkey pressed — current state: ${state}`)
    const pressedAt = Date.now()
    const gap = notePress(pressedAt)
    if (stillHeldAfterGivingUp(gap)) return
    if (state === 'idle') await beginCapture('command', activeCommandHotkey)
    else if (state === 'command') stopCapture()
    else if (isBusy()) pressedWhileBusy(gap, pressedAt, () => void activateCommand())
    else forceReset()
  } catch (err) {
    resetAfterError('activateCommand()', err)
  }
}

function cancel(): void {
  if (isConversation()) return stopCapture()
  offerUndo()
  cancelHoldWatch()
  if (currentSessionId === secondTry) audioFailed(currentSessionId)
  // Invalidate so any in-flight transcription's result is dropped rather than
  // pasted after the user cancelled.
  invalidateSession()
  unregisterEscape()
  setState('idle')
  hideBar()
  restoreTargetWindow()
}

// Kept in a variable because removeListener() needs the same function again.
const guardedCancel = guardOn(cancel)
/** While the key is held, the person decides when it ends. */
const silenceMayEnd = (): boolean => isCapturing(state) && !isConversation() && !(holdCancel && !holdDegraded)
const guardedStop = guardOn((_event, why?: unknown) => {
  if (why !== 'silence') return stopRecording()
  if (!silenceMayEnd()) return
  // Maybe only a pause to think. Nobody pressed anything, so the text comes, but no Enter that could send it half done.
  const enterLeftOut = capture?.alwaysSend === true || sendEnterForSession === currentSessionId
  if (capture) capture.alwaysSend = false
  sendEnterForSession = null
  overlayInfo = { ...overlayInfo, bySilence: true, enterLeftOut }
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
  stopRecording()
})
/** The overlay reports when its stream opens and closes. Every display shows it. */
const guardedMicLive = guardOn((_event, live: unknown, name: unknown) => {
  micLive = live === true
  if (live === true && overlayInfo && capture?.kind !== 'output' && typeof name === 'string' && name.trim()) {
    overlayInfo.sourceName = name.trim().slice(0, 120)
    broadcastToOverlays('dictation:overlay-info', overlayInfo)
  }
  updateMicSign()
  broadcastToOverlays('dictation:mic-live', live === true)
  // Must not happen; if it ever does, nobody can see that microphone, so close it.
  if (live === true && !isCapturing(state)) sendToPrimaryOverlay('dictation:cancel')
})

/** A bar page has just loaded, maybe in the middle of a session: tell it what is going on. */
const guardedOverlayReady = guardOn((event) => {
  if (unsavedCount() > 0) {
    event.sender.send('dictation:waiting-saved', firstIsSaved())
    event.sender.send('dictation:waiting-why', firstWhy())
    event.sender.send('dictation:unsaved', unsavedCount())
    event.sender.send('dictation:bar-key', barKey)
  }
  if (state === 'idle') return unsavedCount() > 0 ? showOverlay() : undefined
  event.sender.send('dictation:state-changed', state)
  if (overlayInfo) event.sender.send('dictation:overlay-info', overlayInfo)
  event.sender.send('dictation:mic-live', micLive)
})
/** The bar with its Stop button is in the page. Usually its first frame follows at once. */
const guardedBarReady = guardOn((event, sessionId: unknown) => {
  if (!opening || opening.ready || opening.sessionId !== sessionId || !isRecorder(event.sender)) return
  clearTimeout(opening.timer)
  opening.ready = true
  opening.timer = setTimeout(() => openMicrophone(false), FRAME_TIMEOUT_MS)
})
/** The bar with its Stop button has been painted. */
const guardedBarShown = guardOn((event, sessionId: unknown) => {
  if (opening && opening.sessionId === sessionId && isRecorder(event.sender)) openMicrophone(true)
})
/** The bar was covered by another program, or came back. */
const guardedBarVisible = guardOn((event, visible: unknown) => {
  if (!isCapturing(state) || !isRecorder(event.sender)) return
  barSeen = visible === true
  // Covered in the middle of a recording that made no sound so far: now a sound has to tell.
  if (barSeen || opening || startWasHeard) return
  startWasHeard = true
  cue('start')
})

/** The recording window measures, every bar shows it. */
const guardedLevel = guardOn((event, level: unknown) => {
  if (isCapturing(state) && isRecorder(event.sender) && typeof level === 'number' && level >= 0 && level <= 1) broadcastToOverlays('dictation:level', level)
})

/** The bar says it before a silence ends the recording, so that a word is enough to go on. */
const guardedSilence = guardOn((event, left: unknown) => {
  if (silenceMayEnd() && isRecorder(event.sender)) broadcastToOverlays('dictation:overlay-info', { endsIn: left === 1 || left === 2 ? left : null })
})

// --- CLI control entry points (Whisperio --toggle/--start/--stop/--cancel/--send) ---
// Thin wrappers over the same handlers the hotkeys use; no logic duplicated.
// A null accelerator means the hold-to-talk release watcher is never started.
export async function cliToggle(): Promise<void> {
  await activateWith(null)
}

export async function cliSend(): Promise<void> {
  await activateWith(null, true)
}

export async function cliStart(): Promise<void> {
  if (state === 'idle') await activateWith(null)
}

export async function cliStop(): Promise<void> {
  if (state === 'recording') await activateWith(null)
  else if (state === 'command') await activateCommand()
}

export function cliCancel(): void {
  if (state !== 'idle') cancel()
}

function unregisterEscape(): void {
  if (globalShortcut.isRegistered('Escape')) {
    globalShortcut.unregister('Escape')
  }
}

/** The settings say what should be kept. A full disk or a locked history can have kept it from that. */
function isInHistory(text: string): boolean {
  try {
    return getRecordings().some((r) => r.transcription?.trim() === text.trim())
  } catch {
    return false
  }
}

async function handleResult(
  _event: unknown,
  text: string,
  sessionId?: number,
  /** 'said' = nothing is missing: the pieces that were sent before had all of it. */
  reason?: 'silent' | 'empty' | 'nothing' | 'said'
): Promise<void> {
  // Drop results from a session the user already cancelled / force-reset / that
  // timed out. Without this, a slow transcription that resolves after the user
  // moved on would auto-paste (and possibly Enter) stale, potentially sensitive
  // text into whatever window now has focus. Checked FIRST so a stale result
  // can't consume the current session's sendEnterForSession flag.
  if (typeof sessionId === 'number' && sessionId !== currentSessionId) {
    console.warn(
      `[Whisperio] Dropping stale transcription result (session ${sessionId} ≠ current ${currentSessionId})`
    )
    return
  }
  // Nothing was recorded: the safety copy has nothing worth keeping either.
  if (reason === 'empty') dropDraft(currentSessionId)
  else releaseDraft(currentSessionId) // no-op once the recording is saved
  let shouldSend = sendEnterForSession !== null && sendEnterForSession === currentSessionId
  sendEnterForSession = null
  const isCommand = activeSessionIsCommand
  activeSessionIsCommand = false
  const target = capture?.target ?? null
  let alwaysSend = capture?.alwaysSend === true
  unregisterEscape()
  const spoken = live
  /** All of it is in the window already. */
  let allThere = false
  let whole = text
  if (spoken) {
    const session = currentSessionId
    await spoken.chain
    if (session !== currentSessionId) return
    const missing = !text?.trim() && reason !== 'said'
    if (missing) shouldSend = alwaysSend = false // a part has no text yet, so nothing may be sent off
    if (reason === 'said') onAllSaid?.(spoken.texts.join(' '), spoken.places, capture?.seconds ?? 0)
    whole = [...spoken.texts, text?.trim()].filter(Boolean).join(' ')
    text = [...spoken.texts.slice(spoken.pasted), text?.trim()].filter(Boolean).join(' ')
    allThere = !text && reason === 'said' && spoken.pasted > 0
    if (text && missing) text += ' '
  }
  if (!allThere && (!text || !text.trim())) {
    if (reason === 'silent') notifyInfo('Whisperio', 'Nothing heard — recording was silent')
    if (reason === 'nothing') notifyInfo('Whisperio', 'No speech was recognised, so nothing was pasted')
    setState('idle')
    hideBar()
    restoreTargetWindow()
    if (reason === 'silent' || reason === 'nothing') showNote(reason === 'silent' ? 'The recording was silent' : 'No speech recognised')
    return
  }
  if (isCommand) {
    await handleCommandResult(text.trim(), target)
    return
  }
  // The user can reset (or start a new dictation) while we are still pasting.
  // From then on this result may not press Enter or touch the state.
  const pastingSession = currentSessionId
  const superseded = (): boolean => pastingSession !== currentSessionId
  let pasted = false
  try {
    setState('pasting')
    hideBar()
    restoreTargetWindow()
    pasted = allThere || await autoPaste(spoken ? text : text.trim(), { target, onlyInTarget: !!spoken || pastingSession === secondTry, cancelled: superseded, inHistory: () => isInHistory(whole) })
    if (pasted && (shouldSend || alwaysSend)) {
      // Small delay so the paste lands before Enter
      await new Promise((r) => setTimeout(r, 100))
      if (superseded()) return
      if (sendEnter(shouldSend ? {} : { onlyIn: target })) console.log('[Whisperio] Sent Enter after paste')
      else notifyInfo('Not sent', 'The text was pasted, but another window came to the front, so Enter was not pressed.')
    }
  } catch (err) {
    console.error('[Whisperio] Error during paste:', err)
  } finally {
    if (!superseded()) {
      setState('idle')
      if (pasted && !(spoken && unsavedCount() > 0)) showPasted(whole.trim())
      else if (unsavedCount() > 0) hideBar()
      startNext()
    }
  }
}

/**
 * COMMAND mode's half of handleResult(): `spokenInstruction` is the just-
 * transcribed command (e.g. "make this more formal"), NOT text to insert.
 * Rewrites the current clipboard contents with it via the app's existing
 * LLM/AI-cleanup client (transcribe.ts's rewriteClipboardForCommand, which
 * reuses the same provider chain as transcript cleanup) and pastes the
 * REWRITTEN result — never the spoken words themselves.
 */
async function handleCommandResult(spokenInstruction: string, target: PasteTarget | null): Promise<void> {
  // The rewrite is a network call: by the time it returns the user may have
  // cancelled and moved to another window, so a late answer must be dropped.
  const commandSession = currentSessionId
  const superseded = (): boolean => commandSession !== currentSessionId
  let pasted = ''
  try {
    const clipboardText = clipboard.readText()
    if (!clipboardText || !clipboardText.trim()) {
      console.warn('[Whisperio] Command mode: clipboard is empty — nothing to rewrite')
      handleCommandError(new Error('Clipboard is empty. Copy some text, then use the command hotkey to rewrite it.'))
      return
    }

    // The bar stays, with a Cancel: this can take a while. It has its own time limit.
    transcribeWatchdog.stop()
    rewriting = new AbortController()
    const canCancel = globalShortcut.isRegistered('Escape') || globalShortcut.register('Escape', cancel)
    overlayInfo = { ...overlayInfo, canCancel, rewriting: true }
    broadcastToOverlays('dictation:overlay-info', overlayInfo)
    const result = await rewriteClipboardForCommand(clipboardText, spokenInstruction, rewriting.signal)
    if (superseded()) {
      console.warn('[Whisperio] Command mode: dropping a rewrite the user already cancelled')
      return
    }
    if (!result.ok) {
      // Fail-soft, same discipline as transcript cleanup: never paste
      // something the model didn't actually produce. The clipboard is left
      // exactly as the user had it.
      console.warn('[Whisperio] Command mode: rewrite failed or was rejected — clipboard left unchanged')
      handleCommandError(new Error(`${result.stopped === 'timeout' ? 'The AI took too long' : 'Rewrite failed'} — the clipboard text was left unchanged. Try again.`))
      return
    }

    rewriting = null
    unregisterEscape()
    setState('pasting')
    hideBar()
    restoreTargetWindow()
    pasted = (await autoPaste(result.text, { target, cancelled: superseded })) ? result.text.trim() : ''
  } catch (err) {
    // NotConfiguredError (no LLM provider set up) lands here — surfaced to
    // the overlay/user via errorHandler.ts's handleCommandError rather than
    // silently pasting the spoken words or the untouched clipboard.
    if (!superseded()) handleCommandError(err instanceof Error ? err : new Error(String(err)))
  } finally {
    if (!superseded()) {
      rewriting = null
      unregisterEscape()
      setState('idle')
      hideBar()
      restoreTargetWindow()
      if (pasted) showPasted(pasted)
      startNext()
    }
  }
}

/** Which hotkey the user wants and which one really works (null = none). */
export type HotkeyStatus = Record<'dictation' | 'send' | 'command' | 'output', { wanted: string; active: string | null; backup?: string }>

export function getHotkeyStatus(): HotkeyStatus {
  const st = loadSettings()
  return {
    dictation: { wanted: st.dictationHotkey || HOTKEY_CANDIDATES[0], active: activeHotkey, ...(backupHotkey ? { backup: backupHotkey } : {}) },
    send: { wanted: st.dictateAndSendHotkey, active: activeSendHotkey },
    command: { wanted: st.commandHotkey, active: activeCommandHotkey },
    output: { wanted: st.outputRecordingHotkey, active: activeOutputHotkey }
  }
}

let onHotkeysChanged: ((s: HotkeyStatus) => void) | null = null
export function setHotkeyListener(listener: (s: HotkeyStatus) => void): void {
  onHotkeysChanged = listener
}

// A held key must not start and stop again and again.
const onDictate = withoutKeyRepeat(activate)
const onBackup = withoutKeyRepeat(activateBackup)
const onSend = withoutKeyRepeat(activateAndSend)
const onOutput = withoutKeyRepeat(activateOutput)
const onCommand = withoutKeyRepeat(activateCommand)

let toldAboutTypingKeys = false
/** Older versions let a single letter become a hotkey, and nobody could type it anywhere. It stays off until changed. */
function withoutTypingKeys(settings: ReturnType<typeof loadSettings>): ReturnType<typeof loadSettings> {
  const safe = { ...settings }
  const off: string[] = []
  for (const field of ['dictationHotkey', 'dictateAndSendHotkey', 'outputRecordingHotkey', 'commandHotkey'] as const) {
    if (!safe[field] || !blocksTyping(safe[field])) continue
    off.push(safe[field])
    safe[field] = ''
  }
  if (off.length > 0 && !toldAboutTypingKeys) {
    toldAboutTypingKeys = true
    // Right after the start the greeting of the tray icon would cover it.
    setTimeout(() => notifyError('Hotkey switched off', `${off.join(' and ')} could not be typed in any other program, so Whisperio does not use it. Click to choose another hotkey.`, 'hotkeys'), 3000)
  }
  return safe
}

export function registerHotkey(): void {
  // Clear any stale shortcuts from previous crashed instances
  globalShortcut.unregisterAll()
  barKey = null

  const settings = withoutTypingKeys(loadSettings())

  // Register main dictation hotkey
  if (settings.dictationHotkey) {
    // User configured a custom hotkey — try it first, fall back to candidates
    try {
      const registered = globalShortcut.register(settings.dictationHotkey, onDictate)
      if (registered) {
        activeHotkey = settings.dictationHotkey
        console.log(`[Whisperio] Custom dictation hotkey ${activeHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Custom hotkey ${settings.dictationHotkey} failed — trying candidates`)
        registerFromCandidates()
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid dictation hotkey "${settings.dictationHotkey}":`, err)
      registerFromCandidates()
    }
  } else {
    registerFromCandidates()
  }

  // Register dictate-and-send hotkey
  if (settings.dictateAndSendHotkey) {
    try {
      const registered = globalShortcut.register(settings.dictateAndSendHotkey, onSend)
      if (registered) {
        activeSendHotkey = settings.dictateAndSendHotkey
        console.log(`[Whisperio] Dictate-and-send hotkey ${activeSendHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Dictate-and-send hotkey ${settings.dictateAndSendHotkey} failed to register`)
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid dictate-and-send hotkey "${settings.dictateAndSendHotkey}":`, err)
    }
  }

  // Register output recording hotkey
  if (settings.outputRecordingHotkey) {
    try {
      const registered = globalShortcut.register(settings.outputRecordingHotkey, onOutput)
      if (registered) {
        activeOutputHotkey = settings.outputRecordingHotkey
        console.log(`[Whisperio] Output recording hotkey ${activeOutputHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Output recording hotkey ${settings.outputRecordingHotkey} failed to register`)
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid output recording hotkey "${settings.outputRecordingHotkey}":`, err)
    }
  }

  // Register COMMAND-mode hotkey (none by default; the user picks one)
  if (settings.commandHotkey) {
    try {
      const registered = globalShortcut.register(settings.commandHotkey, onCommand)
      if (registered) {
        activeCommandHotkey = settings.commandHotkey
        console.log(`[Whisperio] Command hotkey ${activeCommandHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Command hotkey ${settings.commandHotkey} failed to register`)
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid command hotkey "${settings.commandHotkey}":`, err)
    }
  }

  registerBackup() // after the person's own hotkeys, which come first

  // Saving the settings registers everything again; a dictation in progress still needs its Escape,
  // and so does a command until its answer is there.
  if ((isCapturing(state) && !isConversation()) || (state === 'transcribing' && (activeSessionIsCommand || rewriting))) globalShortcut.register('Escape', cancel)

  ipcMain.on('dictation:cancel', guardedCancel)
  ipcMain.on('dictation:stop', guardedStop)
  ipcMain.on('dictation:mic-live', guardedMicLive)
  ipcMain.on('dictation:overlay-ready', guardedOverlayReady)
  ipcMain.on('dictation:bar-shown', guardedBarShown)
  ipcMain.on('dictation:bar-ready', guardedBarReady)
  ipcMain.on('dictation:bar-visible', guardedBarVisible)
  ipcMain.on('dictation:level', guardedLevel)
  ipcMain.on('dictation:silence', guardedSilence)
  ipcMain.on('dictation:unsaved-action', guardedUnsaved)
  ipcMain.on('dictation:leave-bar', guardedLeaveBar)
  ipcMain.on('dictation:undo-cancel', guardedUndo)
  ipcMain.handle('dictation:result', guard(handleResult))
  updateBarKey() // after the person's own hotkeys, which come first
  onHotkeysChanged?.(getHotkeyStatus())
}

/**
 * Some Bluetooth headsets stop sending their button as soon as their microphone is open, and then a recording could not
 * be ended with it. So a media key as the dictation hotkey always has one from the keyboard beside it.
 */
function registerBackup(): void {
  if (!isMediaKey(activeHotkey)) return
  backupHotkey = HOTKEY_CANDIDATES.find((key) => !globalShortcut.isRegistered(key) && globalShortcut.register(key, onBackup)) ?? null
  if (!backupHotkey) console.warn('[Whisperio] No keyboard hotkey is free beside the media key')
}

function registerFromCandidates(): void {
  for (const hotkey of HOTKEY_CANDIDATES) {
    const registered = globalShortcut.register(hotkey, onDictate)
    if (registered) {
      activeHotkey = hotkey
      console.log(`[Whisperio] Global shortcut ${hotkey} registered successfully`)
      break
    } else {
      console.warn(`[Whisperio] ${hotkey} unavailable — trying next`)
    }
  }

  if (!activeHotkey) {
    console.error(
      '[Whisperio] ALL hotkey candidates failed to register: ' +
      HOTKEY_CANDIDATES.join(', ') +
      '. Close other apps that may claim these shortcuts.'
    )
  }
}

export function unregisterHotkey(): void {
  cancelHoldWatch()
  dropBarKey()
  if (activeHotkey) {
    globalShortcut.unregister(activeHotkey)
    activeHotkey = null
  }
  if (backupHotkey) {
    globalShortcut.unregister(backupHotkey)
    backupHotkey = null
  }
  if (activeSendHotkey) {
    globalShortcut.unregister(activeSendHotkey)
    activeSendHotkey = null
  }
  if (activeOutputHotkey) {
    globalShortcut.unregister(activeOutputHotkey)
    activeOutputHotkey = null
  }
  if (activeCommandHotkey) {
    globalShortcut.unregister(activeCommandHotkey)
    activeCommandHotkey = null
  }
  unregisterEscape()
  ipcMain.removeListener('dictation:cancel', guardedCancel)
  ipcMain.removeListener('dictation:stop', guardedStop)
  ipcMain.removeListener('dictation:mic-live', guardedMicLive)
  ipcMain.removeListener('dictation:overlay-ready', guardedOverlayReady)
  ipcMain.removeListener('dictation:bar-shown', guardedBarShown)
  ipcMain.removeListener('dictation:bar-ready', guardedBarReady)
  ipcMain.removeListener('dictation:bar-visible', guardedBarVisible)
  ipcMain.removeListener('dictation:level', guardedLevel)
  ipcMain.removeListener('dictation:silence', guardedSilence)
  ipcMain.removeListener('dictation:unsaved-action', guardedUnsaved)
  ipcMain.removeListener('dictation:leave-bar', guardedLeaveBar)
  ipcMain.removeListener('dictation:undo-cancel', guardedUndo)
  ipcMain.removeHandler('dictation:result')
}

export function reRegisterHotkeys(): void {
  unregisterHotkey()
  registerHotkey()
}

export function pauseHotkeys(): void {
  if (activeHotkey) globalShortcut.unregister(activeHotkey)
  if (backupHotkey) globalShortcut.unregister(backupHotkey)
  if (activeSendHotkey) globalShortcut.unregister(activeSendHotkey)
  if (activeOutputHotkey) globalShortcut.unregister(activeOutputHotkey)
  if (activeCommandHotkey) globalShortcut.unregister(activeCommandHotkey)
  dropBarKey()
  console.log('[Whisperio] Hotkeys paused for recording')
}

const MEDIA_KEYS = ['MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop']
/**
 * While a hotkey is being chosen: a media key often goes to the player and not to the window, so it is listened for like a
 * hotkey and reported. Ends with resumeHotkeys().
 */
export function listenForMediaKeys(pressed: (key: string) => void): void {
  for (const key of MEDIA_KEYS) globalShortcut.register(key, () => pressed(key))
}

export function resumeHotkeys(): void {
  for (const key of MEDIA_KEYS) globalShortcut.unregister(key)
  if (activeHotkey) globalShortcut.register(activeHotkey, onDictate)
  if (backupHotkey) globalShortcut.register(backupHotkey, onBackup)
  if (activeSendHotkey) globalShortcut.register(activeSendHotkey, onSend)
  if (activeOutputHotkey) globalShortcut.register(activeOutputHotkey, onOutput)
  if (activeCommandHotkey) globalShortcut.register(activeCommandHotkey, onCommand)
  updateBarKey()
  console.log('[Whisperio] Hotkeys resumed')
}

export function getActiveHotkey(): string | null {
  return activeHotkey
}

export function getActiveSendHotkey(): string | null {
  return activeSendHotkey
}

export function getActiveCommandHotkey(): string | null {
  return activeCommandHotkey
}
