import { createOverlayWindow, destroyOverlay, setRecorderGoneHandler } from './overlayWindow'
import { listenForMediaKeys, registerHotkey, unregisterHotkey, getActiveHotkey, reRegisterHotkeys, pauseHotkeys, resumeHotkeys, cliToggle, cliSend, cliStart, cliStop, cliCancel, startConversation, stopRecording, recorderGone, setRecoveredListener, getConversationState, setConversationListener, getHotkeyStatus, setHotkeyListener, setMicSignListener, holdUnsavedAudio, audioFailed, setUnsavedActions, pauseConversation, acceptPiece, saidLive, setAllSaidListener, setupSeen } from './hotkeyManager'
import { ensureAccessibilityPermission } from './autoPaste'
import { flushPendingClipboardRestore } from './clipboardRestore'

export { listenForMediaKeys, reRegisterHotkeys, pauseHotkeys, resumeHotkeys, cliToggle, cliSend, cliStart, cliStop, cliCancel, startConversation, stopRecording, getConversationState, setConversationListener, getHotkeyStatus, setHotkeyListener, setMicSignListener, holdUnsavedAudio, audioFailed, setUnsavedActions, pauseConversation, acceptPiece, saidLive, setAllSaidListener, setupSeen }

/** `onRecovered` runs when an interrupted recording was moved to the history. */
export function initDictation(onRecovered: () => void): void {
  setRecoveredListener(onRecovered)
  setRecorderGoneHandler(recorderGone)
  createOverlayWindow()
  registerHotkey()
  // macOS: prompt for Accessibility up front so auto-paste (⌘V) works after dictation.
  ensureAccessibilityPermission(true)
  const key = getActiveHotkey()
  if (key) {
    console.log(`[Whisperio] Module initialized — ${key} to activate`)
  } else {
    console.error('[Whisperio] Module initialized but NO hotkey registered!')
  }
}

export function cleanupDictation(): void {
  // Best effort: put the user's clipboard back before quitting.
  flushPendingClipboardRestore()
  unregisterHotkey()
  destroyOverlay()
}
