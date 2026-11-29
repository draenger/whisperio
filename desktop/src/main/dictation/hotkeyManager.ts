import { isHoldEffective, effectiveHotkeyMode, isMediaKeyAccelerator } from './overlayHint'
import { globalShortcut, ipcMain, clipboard, BrowserWindow } from 'electron'
import {
  showOverlay,
  hideOverlay,
  ensureOverlayReady,
  broadcastToOverlays,
  sendToPrimaryOverlay
} from './overlayWindow'
import {
  autoPaste,
  captureTargetWindow,
  restoreTargetWindow,
  sendEnter,
  focusKeeper,
  pinnedWindow,
  reportPinnedBlocked
} from './autoPaste'
import { loadSettings, saveSettings } from '../settingsManager'
import { watchKeyRelease, setKeyHoldNotifier } from './keyHold'
// COMMAND mode (v1.7): rewrite the clipboard per a spoken instruction instead
// of inserting the spoken words — reuses the same LLM candidate chain as
// transcript cleanup (buildCleanupCandidates/selectProvider), it just runs a
// different prompt (llm/prompts.ts's buildCommandMessages via
// postprocess.ts's rewriteSelection). transcribe.ts's NotConfiguredError
// (thrown when no LLM provider is reachable) is caught generically below and
// surfaced via handleCommandError — see that class's doc comment for why
// command mode can't just fail soft the way transcript cleanup does.
import { rewriteClipboardForCommand } from '../transcribe'
import { handleCommandError, notifyInfo } from '../errorHandler'
import { createWatchdog, onTranscriptionActivity } from './watchdog'

setKeyHoldNotifier((title, body) => notifyInfo(title, body))

export type DictationState = 'idle' | 'recording' | 'transcribing' | 'pasting' | 'command'

// Try these hotkeys in order — first successful registration wins
const HOTKEY_CANDIDATES = [
  'Ctrl+Shift+Space',
  'Alt+Shift+Space',
  'Ctrl+Alt+D'
]

let activeHotkey: string | null = null
let activeSendHotkey: string | null = null
let activeOutputHotkey: string | null = null
let activeCommandHotkey: string | null = null
/** Keyboard twin of a media-key dictation hotkey (see registerBackupHotkey). */
let activeBackupHotkey: string | null = null
let activePinHotkey: string | null = null
let activeLiveHotkey: string | null = null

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
  cancelHoldWatch()
  clearSessionFlags()
  return ++currentSessionId
}

/** Invalidate any in-flight session so a late result is dropped. */
function invalidateSession(): void {
  cancelHoldWatch()
  clearSessionFlags()
  currentSessionId++
}

/** Clear per-session flags; called by every start/reset/invalidate path. */
function clearSessionFlags(): void {
  sendEnterForSession = null
  autoSendForSession = null
  activeSessionIsCommand = false
  live = null
}

/** State of a live-transcription session (chunks pasted while recording), or null. */
let live: {
  sessionId: number
  /** deliveries run one after another */
  chain: Promise<void>
  pasted: boolean
  /** text a pinned window could not take; kept together on the clipboard */
  blocked: string
} | null = null

async function handleLiveChunk(_event: unknown, text: unknown, sessionId: unknown): Promise<void> {
  const session = live
  if (!session || sessionId !== session.sessionId || sessionId !== currentSessionId) return
  if (state !== 'recording' && state !== 'transcribing') return
  if (typeof text !== 'string' || !text.trim()) return
  const chunk = `${text.trim()} `
  session.chain = session.chain
    .then(async () => {
      // cancelled while this chunk was queued
      if (session.sessionId !== currentSessionId) return
      await deliverLive(session, chunk, false)
    })
    .catch((err) => console.error('[Whisperio] Error pasting live chunk:', err))
  await session.chain
}

/** Paste one piece of a live session; once a piece is blocked, nothing more is typed. */
async function deliverLive(session: NonNullable<typeof live>, text: string, send: boolean): Promise<void> {
  if (!session.blocked && (await deliverDictation(text, send))) {
    session.pasted = true
    return
  }
  session.blocked += text
  reportPinnedBlocked(session.blocked)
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
/** Same, but requested by the "always send" setting; a whisperio:// stop withdraws it. */
let autoSendForSession: number | null = null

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
    // Invalidate so a result that arrives after this is dropped
    // rather than auto-pasted into whatever now has focus.
    invalidateSession()
    setState('idle')
    hideOverlay()
    restoreTargetWindow()
    notifyInfo('Whisperio', 'Transcription took too long and was cancelled')
  }
})
onTranscriptionActivity(() => {
  if (state === 'transcribing') transcribeWatchdog.touch()
})

export function getState(): DictationState {
  return state
}

/** Runs while recording: where to return focus after an overlay button click. */
let focusPoll: ReturnType<typeof setInterval> | null = null
const FOCUS_POLL_MS = 150

function trackFocus(recording: boolean): void {
  if (focusPoll) clearInterval(focusPoll)
  focusPoll = null
  if (!recording) return
  focusKeeper.remember()
  focusPoll = setInterval(() => focusKeeper.remember(), FOCUS_POLL_MS)
}

/** Overlay Stop button. */
function stopFromOverlay(): void {
  focusKeeper.giveBack()
  stopRecording()
}

/** Overlay Cancel button. */
function cancelFromOverlay(): void {
  focusKeeper.giveBack()
  cancel()
}

function setState(newState: DictationState): void {
  console.log(`[Whisperio] State: ${state} → ${newState}`)
  state = newState
  trackFocus(newState === 'recording' || newState === 'command')
  broadcastToOverlays('dictation:state-changed', newState)

  // Start/clear watchdog for transcribing state
  transcribeWatchdog.stop()
  if (newState === 'transcribing') transcribeWatchdog.start()
}

async function activate(): Promise<void> {
  await activateWith(activeHotkey)
}

async function activateBackup(): Promise<void> {
  await activateWith(activeBackupHotkey)
}

/**
 * End the running recording (dictation, system audio or command) and transcribe
 * it. Every way of stopping goes through here: any dictation hotkey, the overlay
 * Stop button and the CLI.
 */
function stopRecording(): void {
  if (state !== 'recording' && state !== 'command') return
  cancelHoldWatch()
  unregisterEscape()
  setState('transcribing')
  // Tag the result the renderer is about to produce with this session id.
  sendToPrimaryOverlay('dictation:deactivate', currentSessionId)
}

/** What every overlay window currently shows; updated as the recording comes alive. */
let overlayInfo: Record<string, unknown> = {}

function publishOverlayInfo(update: Record<string, unknown>): void {
  overlayInfo = { ...overlayInfo, ...update }
  broadcastToOverlays('dictation:overlay-info', overlayInfo)
}

function resetOverlayInfo(info: Record<string, unknown>): void {
  overlayInfo = {}
  publishOverlayInfo({ sourceName: '', live: false, autoSend: false, liveTranscription: false, ...info })
}

/**
 * The recording overlay reports that its microphone is live and what it is
 * called; only one window records, every window has to show it.
 */
function handleCaptureLive(_event: unknown, sessionId: unknown, sourceName: unknown): void {
  if (sessionId !== currentSessionId || (state !== 'recording' && state !== 'command')) return
  publishOverlayInfo({
    live: true,
    ...(typeof sourceName === 'string' && sourceName ? { sourceName: sourceName.slice(0, 120) } : {})
  })
}

/** What the overlay should name as the stop key(s). */
function stopKeysLabel(primary: string | null): string {
  const label = primary || 'hotkey'
  return isMediaKeyAccelerator(primary) && activeBackupHotkey ? `${label} or ${activeBackupHotkey}` : label
}

/** Start the release watcher for hold mode; falls back to toggle if unavailable. */
function startHoldWatch(accel: string | null, pressedAt: number): void {
  if (!accel || effectiveHotkeyMode(loadSettings().hotkeyMode, accel) !== 'hold') return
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
      unregisterEscape()
      holdReleasedAt = Date.now()
      setState('transcribing')
      sendToPrimaryOverlay('dictation:deactivate', currentSessionId)
    },
    {
      // Hold detection judged unreliable (macOS): keep recording, next press stops
      // (toggle semantics), and tell the overlays to show the toggle hint.
      onFallback: () => {
        if (state !== 'recording' || sessionId !== currentSessionId) return
        holdDegraded = true
        publishOverlayInfo({ hold: false })
      }
    }
  )
  holdCancel = cancelFn
}

/**
 * Plain dictation entry point. `fromUrl` marks a whisperio:// link: such a link
 * must never be able to make Whisperio press Enter.
 */
async function activateWith(accel: string | null, sendEnter = false, fromUrl = false): Promise<void> {
  try {
    const pressedAt = Date.now()
    console.log(`[Whisperio] Hotkey pressed — current state: ${state}`)
    // Hold mode: auto-repeated press callbacks while the key is held must not
    // act as a second tap — the release watcher ends the recording.
    if (holdCancel && !holdDegraded && state === 'recording') return
    if (state === 'transcribing' && holdReleasedAt && pressedAt - holdReleasedAt < POST_RELEASE_IGNORE_MS) return
    if (state === 'idle') {
      // First tap — capture target window, ensure overlay, start recording
      captureTargetWindow()
      const overlay = await ensureOverlayReady()
      if (!overlay) {
        console.error('[Whisperio] Overlay window not available — cannot activate')
        return
      }
      startSession()
      if (sendEnter) sendEnterForSession = currentSessionId
      const settings = loadSettings()
      if (!fromUrl && settings.dictateAlwaysSends === true) autoSendForSession = currentSessionId
      // Not in hold-to-talk: pasting while the shortcut is held would merge its modifiers into Ctrl+V.
      const holding = isHoldEffective(effectiveHotkeyMode(settings.hotkeyMode, accel), process.platform)
      if (settings.liveTranscription === true && !(accel && holding)) {
        live = { sessionId: currentSessionId, chain: Promise.resolve(), pasted: false, blocked: '' }
      }
      setState('recording')
      showOverlay()
      // Only the primary overlay records audio; all overlays show visual state
      sendToPrimaryOverlay('dictation:activate', currentSessionId, ...(live ? [true] : []))
      // Send overlay info (audio source + hotkey) to all overlays
      resetOverlayInfo({
        stopHotkey: stopKeysLabel(activeHotkey),
        hold: isHoldEffective(effectiveHotkeyMode(loadSettings().hotkeyMode, accel ?? activeHotkey), process.platform),
        pinnedTitle: pinnedWindow.status()?.title,
        autoSend: sendEnterForSession !== null || autoSendForSession !== null,
        liveTranscription: live !== null,
        recordingType: 'input' as const
      })
      // Register Escape as temporary cancel shortcut
      if (!globalShortcut.isRegistered('Escape')) {
        globalShortcut.register('Escape', cancel)
      }
      startHoldWatch(accel, pressedAt)
    } else if (state === 'recording' || state === 'command') {
      // Second tap — stop recording, transcribe. A command session started with
      // another key is stopped the same way (never thrown away).
      if (sendEnter && state === 'recording') sendEnterForSession = currentSessionId
      if (fromUrl) autoSendForSession = null
      stopRecording()
    } else if (state === 'transcribing' || state === 'pasting') {
      // Stuck in transcribing/pasting — force reset so the user can try again.
      // Invalidate so the abandoned transcription's result is dropped, not pasted.
      console.warn(`[Whisperio] Force-resetting from stuck "${state}" state`)
      invalidateSession()
      activeSessionIsCommand = false
      unregisterEscape()
      setState('idle')
      hideOverlay()
      restoreTargetWindow()
    }
  } catch (err) {
    console.error('[Whisperio] Error in activate():', err)
    // Force reset to idle so the user can try again
    invalidateSession()
    setState('idle')
    hideOverlay()
  }
}

async function activateAndSend(): Promise<void> {
  await activateWith(activeSendHotkey, true)
}

async function activateOutput(): Promise<void> {
  try {
    console.log(`[Whisperio] Output hotkey pressed — current state: ${state}`)
    if (state === 'idle') {
      captureTargetWindow()
      const overlay = await ensureOverlayReady()
      if (!overlay) {
        console.error('[Whisperio] Overlay window not available — cannot activate output recording')
        return
      }
      startSession()
      setState('recording')
      showOverlay()
      sendToPrimaryOverlay('dictation:activate-output', currentSessionId)
      resetOverlayInfo({
        sourceName: 'System Audio',
        stopHotkey: activeOutputHotkey || 'hotkey',
        hold: false,
        recordingType: 'output' as const
      })
      if (!globalShortcut.isRegistered('Escape')) {
        globalShortcut.register('Escape', cancel)
      }
    } else if (state === 'recording' || state === 'command') {
      stopRecording()
    } else if (state === 'transcribing' || state === 'pasting') {
      console.warn(`[Whisperio] Force-resetting from stuck "${state}" state`)
      invalidateSession()
      activeSessionIsCommand = false
      unregisterEscape()
      setState('idle')
      hideOverlay()
      restoreTargetWindow()
    }
  } catch (err) {
    console.error('[Whisperio] Error in activateOutput():', err)
    invalidateSession()
    setState('idle')
    hideOverlay()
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
    if (state === 'idle') {
      // First tap — capture target window, ensure overlay, start recording
      captureTargetWindow()
      const overlay = await ensureOverlayReady()
      if (!overlay) {
        console.error('[Whisperio] Overlay window not available — cannot activate command mode')
        return
      }
      startSession()
      activeSessionIsCommand = true
      setState('command')
      showOverlay()
      // Command mode records mic input exactly like normal dictation — the
      // spoken words are the rewrite INSTRUCTION, not text to insert.
      sendToPrimaryOverlay('dictation:activate', currentSessionId)
      resetOverlayInfo({
        stopHotkey: activeCommandHotkey || 'hotkey',
        hold: false,
        recordingType: 'input' as const
      })
      if (!globalShortcut.isRegistered('Escape')) {
        globalShortcut.register('Escape', cancel)
      }
    } else if (state === 'command' || state === 'recording') {
      // Second tap (or the command key during a dictation) — stop and transcribe
      stopRecording()
    } else if (state === 'transcribing' || state === 'pasting') {
      // Another dictation mode is stuck/in-progress — force reset so the user
      // can try again rather than silently ignoring the command hotkey.
      console.warn(`[Whisperio] Force-resetting from stuck "${state}" state (command hotkey)`)
      invalidateSession()
      activeSessionIsCommand = false
      unregisterEscape()
      setState('idle')
      hideOverlay()
      restoreTargetWindow()
    }
  } catch (err) {
    console.error('[Whisperio] Error in activateCommand():', err)
    invalidateSession()
    activeSessionIsCommand = false
    setState('idle')
    hideOverlay()
  }
}

function cancel(): void {
  cancelHoldWatch()
  // Invalidate so any in-flight transcription's result is dropped rather than
  // pasted after the user cancelled.
  invalidateSession()
  unregisterEscape()
  sendToPrimaryOverlay('dictation:cancel')
  setState('idle')
  hideOverlay()
  restoreTargetWindow()
}

// --- CLI control entry points (Whisperio --toggle/--start/--stop/--cancel/--send) ---
// Thin wrappers over the same handlers the hotkeys use; no logic duplicated.
// A null accelerator means the hold-to-talk release watcher is never started.
export async function cliToggle(fromUrl = false): Promise<void> {
  await activateWith(null, false, fromUrl)
}

export async function cliSend(): Promise<void> {
  await activateWith(null, true)
}

export async function cliStart(fromUrl = false): Promise<void> {
  if (state === 'idle') await activateWith(null, false, fromUrl)
}

export async function cliStop(fromUrl = false): Promise<void> {
  if (state === 'recording') await activateWith(null, false, fromUrl)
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

async function handleResult(
  _event: Electron.IpcMainInvokeEvent,
  text: string,
  sessionId?: number,
  reason?: 'silent'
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
  const shouldSend =
    sendEnterForSession === currentSessionId || autoSendForSession === currentSessionId
  sendEnterForSession = null
  autoSendForSession = null
  const liveSession = live && live.sessionId === currentSessionId ? live : null
  const isCommand = activeSessionIsCommand
  activeSessionIsCommand = false
  unregisterEscape()
  if (liveSession) {
    try {
      setState('pasting')
      hideOverlay()
      await finishLive(liveSession, text?.trim() ?? '', shouldSend)
    } catch (err) {
      console.error('[Whisperio] Error finishing live transcription:', err)
    } finally {
      // a new session may have started if this one was cancelled meanwhile
      if (liveSession.sessionId === currentSessionId) {
        live = null
        setState('idle')
      }
    }
    return
  }
  if (!text || !text.trim()) {
    if (reason === 'silent') notifyInfo('Whisperio', 'Nothing heard — recording was silent')
    setState('idle')
    hideOverlay()
    restoreTargetWindow()
    return
  }
  if (isCommand) {
    await handleCommandResult(text.trim())
    return
  }
  try {
    setState('pasting')
    hideOverlay()
    await deliverDictation(text.trim(), shouldSend)
  } catch (err) {
    console.error('[Whisperio] Error during paste:', err)
  } finally {
    setState('idle')
  }
}

/**
 * Paste dictated text: into the pinned window when one is assigned, otherwise
 * into the locked / current window. A pinned window that cannot take the text
 * never causes a paste (or Enter) somewhere else.
 */
async function deliverDictation(text: string, send: boolean): Promise<boolean> {
  const delivery = pinnedWindow.deliver()
  if (delivery === 'missing' || delivery === 'failed') {
    console.warn(`[Whisperio] Pinned window ${delivery} — text left on the clipboard`)
    // live sessions report all their blocked text at once (deliverLive)
    if (!live) reportPinnedBlocked(text)
    return false
  }
  const pinned = delivery === 'ready'
  if (!pinned) restoreTargetWindow()
  const canType = pinned ? () => pinnedWindow.isForeground() : undefined
  const pasted = await (canType ? autoPaste(text, { canType }) : autoPaste(text))
  if (pasted === false) {
    if (pinned && !live && !pinnedWindow.isForeground()) reportPinnedBlocked(text)
    return false
  }
  if (send) await pressEnter(canType)
  return true
}

async function pressEnter(canType?: () => boolean): Promise<void> {
  // Small delay so the paste lands before Enter
  await new Promise((r) => setTimeout(r, 100))
  if (canType && !canType()) {
    console.warn('[Whisperio] Pinned window lost focus — Enter not sent')
    return
  }
  sendEnter()
  console.log('[Whisperio] Sent Enter after paste (dictate-and-send)')
}

/** The last piece of a live session (possibly empty), then Enter if requested. */
async function finishLive(session: NonNullable<typeof live>, text: string, send: boolean): Promise<void> {
  await session.chain
  if (session.sessionId !== currentSessionId) return
  if (text) {
    await deliverLive(session, send ? text : `${text} `, send)
    return
  }
  if (!send || !session.pasted || session.blocked) return
  const delivery = pinnedWindow.deliver()
  if (delivery === 'missing' || delivery === 'failed') return
  if (delivery === 'none') restoreTargetWindow()
  await pressEnter(delivery === 'ready' ? () => pinnedWindow.isForeground() : undefined)
}

/** Live-transcription hotkey: flips the setting; applies from the next recording. */
function toggleLiveTranscription(): void {
  try {
    const on = loadSettings().liveTranscription !== true
    saveSettings({ liveTranscription: on })
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings:live-transcription-changed', on)
    }
    notifyInfo(
      'Whisperio',
      `Live transcription ${on ? 'on' : 'off'}${state === 'idle' ? '' : ' (from the next recording)'}`
    )
  } catch (err) {
    console.warn('[Whisperio] could not toggle live transcription:', (err as Error)?.message)
  }
}

/** Pin-window hotkey: pin the focused window, or unpin it if already pinned. */
function togglePin(): void {
  const result = pinnedWindow.toggleForeground()
  if (result === 'ignored') return
  const status = result === 'pinned' ? pinnedWindow.status() : null
  notifyInfo('Whisperio', status ? `Pinned: ${status.title}` : 'Window unpinned')
}

/**
 * COMMAND mode's half of handleResult(): `spokenInstruction` is the just-
 * transcribed command (e.g. "make this more formal"), NOT text to insert.
 * Rewrites the current clipboard contents with it via the app's existing
 * LLM/AI-cleanup client (transcribe.ts's rewriteClipboardForCommand, which
 * reuses the same provider chain as transcript cleanup) and pastes the
 * REWRITTEN result — never the spoken words themselves.
 */
async function handleCommandResult(spokenInstruction: string): Promise<void> {
  try {
    setState('pasting')
    hideOverlay()
    restoreTargetWindow()

    const clipboardText = clipboard.readText()
    if (!clipboardText || !clipboardText.trim()) {
      console.warn('[Whisperio] Command mode: clipboard is empty — nothing to rewrite')
      handleCommandError(new Error('Clipboard is empty. Copy some text, then use the command hotkey to rewrite it.'))
      return
    }

    const result = await rewriteClipboardForCommand(clipboardText, spokenInstruction)
    if (!result.ok) {
      // Fail-soft, same discipline as transcript cleanup: never paste
      // something the model didn't actually produce. The clipboard is left
      // exactly as the user had it.
      console.warn('[Whisperio] Command mode: rewrite failed or was rejected — clipboard left unchanged')
      handleCommandError(new Error('Rewrite failed — the clipboard text was left unchanged. Try again.'))
      return
    }

    await autoPaste(result.text)
  } catch (err) {
    // NotConfiguredError (no LLM provider set up) lands here — surfaced to
    // the overlay/user via errorHandler.ts's handleCommandError rather than
    // silently pasting the spoken words or the untouched clipboard.
    handleCommandError(err instanceof Error ? err : new Error(String(err)))
  } finally {
    setState('idle')
  }
}

export function registerHotkey(): void {
  // Clear any stale shortcuts from previous crashed instances
  globalShortcut.unregisterAll()

  const settings = loadSettings()

  // Register main dictation hotkey
  if (settings.dictationHotkey) {
    // User configured a custom hotkey — try it first, fall back to candidates
    try {
      const registered = globalShortcut.register(settings.dictationHotkey, activate)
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
      const registered = globalShortcut.register(settings.dictateAndSendHotkey, activateAndSend)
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
      const registered = globalShortcut.register(settings.outputRecordingHotkey, activateOutput)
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

  // Register COMMAND-mode hotkey (defaults to Ctrl+Shift+C — see
  // settingsManager.ts's DEFAULT_SETTINGS.commandHotkey; empty string opts out)
  if (settings.commandHotkey) {
    try {
      const registered = globalShortcut.register(settings.commandHotkey, activateCommand)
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

  // Register pin-window hotkey (Windows only; empty by default)
  if (settings.pinWindowHotkey && pinnedWindow.supported) {
    try {
      if (globalShortcut.register(settings.pinWindowHotkey, togglePin)) {
        activePinHotkey = settings.pinWindowHotkey
        console.log(`[Whisperio] Pin-window hotkey ${activePinHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Pin-window hotkey ${settings.pinWindowHotkey} failed to register`)
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid pin-window hotkey "${settings.pinWindowHotkey}":`, err)
    }
  }

  if (settings.liveTranscriptionHotkey) {
    try {
      if (globalShortcut.register(settings.liveTranscriptionHotkey, toggleLiveTranscription)) {
        activeLiveHotkey = settings.liveTranscriptionHotkey
        console.log(`[Whisperio] Live-transcription hotkey ${activeLiveHotkey} registered`)
      } else {
        console.warn(`[Whisperio] Live-transcription hotkey ${settings.liveTranscriptionHotkey} failed to register`)
      }
    } catch (err) {
      console.error(`[Whisperio] Invalid live-transcription hotkey "${settings.liveTranscriptionHotkey}":`, err)
    }
  }

  registerBackupHotkey()

  ipcMain.on('dictation:stop', stopFromOverlay)
  ipcMain.on('dictation:capture-live', handleCaptureLive)
  ipcMain.on('dictation:cancel', cancelFromOverlay)
  ipcMain.handle('dictation:result', handleResult)
  ipcMain.handle('dictation:live-chunk', handleLiveChunk)
}

/**
 * A media key can vanish while recording (a Bluetooth headset switches to its
 * hands-free profile as soon as its microphone opens and stops sending
 * Play/Pause), so a media-key dictation hotkey always gets a keyboard twin.
 * Runs last: shortcuts the user assigned elsewhere win.
 */
function registerBackupHotkey(): void {
  if (!isMediaKeyAccelerator(activeHotkey)) return
  const taken = [activeSendHotkey, activeOutputHotkey, activeCommandHotkey]
  for (const hotkey of HOTKEY_CANDIDATES) {
    if (taken.includes(hotkey)) continue
    if (globalShortcut.register(hotkey, activateBackup)) {
      activeBackupHotkey = hotkey
      console.log(`[Whisperio] Keyboard backup hotkey ${hotkey} registered`)
      return
    }
  }
  console.warn('[Whisperio] No keyboard backup hotkey available — stop via overlay or Escape')
}

function registerFromCandidates(): void {
  for (const hotkey of HOTKEY_CANDIDATES) {
    const registered = globalShortcut.register(hotkey, activate)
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
  if (activeHotkey) {
    globalShortcut.unregister(activeHotkey)
    activeHotkey = null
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
  if (activeBackupHotkey) {
    globalShortcut.unregister(activeBackupHotkey)
    activeBackupHotkey = null
  }
  if (activePinHotkey) {
    globalShortcut.unregister(activePinHotkey)
    activePinHotkey = null
  }
  if (activeLiveHotkey) {
    globalShortcut.unregister(activeLiveHotkey)
    activeLiveHotkey = null
  }
  unregisterEscape()
  ipcMain.removeListener('dictation:stop', stopFromOverlay)
  ipcMain.removeListener('dictation:capture-live', handleCaptureLive)
  ipcMain.removeListener('dictation:cancel', cancelFromOverlay)
  ipcMain.removeHandler('dictation:result')
  ipcMain.removeHandler('dictation:live-chunk')
}

export function reRegisterHotkeys(): void {
  unregisterHotkey()
  registerHotkey()
}

export function pauseHotkeys(): void {
  if (activeHotkey) globalShortcut.unregister(activeHotkey)
  if (activeSendHotkey) globalShortcut.unregister(activeSendHotkey)
  if (activeOutputHotkey) globalShortcut.unregister(activeOutputHotkey)
  if (activeCommandHotkey) globalShortcut.unregister(activeCommandHotkey)
  if (activeBackupHotkey) globalShortcut.unregister(activeBackupHotkey)
  if (activePinHotkey) globalShortcut.unregister(activePinHotkey)
  if (activeLiveHotkey) globalShortcut.unregister(activeLiveHotkey)
  console.log('[Whisperio] Hotkeys paused for recording')
}

export function resumeHotkeys(): void {
  if (activeHotkey) globalShortcut.register(activeHotkey, activate)
  if (activeSendHotkey) globalShortcut.register(activeSendHotkey, activateAndSend)
  if (activeOutputHotkey) globalShortcut.register(activeOutputHotkey, activateOutput)
  if (activeCommandHotkey) globalShortcut.register(activeCommandHotkey, activateCommand)
  if (activeBackupHotkey) globalShortcut.register(activeBackupHotkey, activateBackup)
  if (activePinHotkey) globalShortcut.register(activePinHotkey, togglePin)
  if (activeLiveHotkey) globalShortcut.register(activeLiveHotkey, toggleLiveTranscription)
  console.log('[Whisperio] Hotkeys resumed')
}

const CAPTURE_MEDIA_KEYS = ['MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop']
let mediaCaptureKeys: string[] = []

/** While a settings field records a shortcut: grab media keys and report the pressed one. */
export function startMediaCapture(onKey: (accel: string) => void): void {
  stopMediaCapture()
  for (const k of CAPTURE_MEDIA_KEYS) {
    try {
      if (globalShortcut.register(k, () => onKey(k))) mediaCaptureKeys.push(k)
    } catch (err) {
      console.warn(`[Whisperio] media capture: cannot register ${k}:`, (err as Error)?.message)
    }
  }
}

export function stopMediaCapture(): void {
  for (const k of mediaCaptureKeys) globalShortcut.unregister(k)
  mediaCaptureKeys = []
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
