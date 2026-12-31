import { createOverlayWindow, destroyOverlay, setRecorderGoneHandler } from './overlayWindow'
import { registerHotkey, unregisterHotkey, getActiveHotkey, reRegisterHotkeys, pauseHotkeys, resumeHotkeys, cliToggle, cliSend, cliStart, cliStop, cliCancel, startConversation, stopRecording, recorderGone, getConversationState, setConversationListener } from './hotkeyManager'
import { ensureAccessibilityPermission } from './autoPaste'
import { flushPendingClipboardRestore } from './clipboardRestore'

export { reRegisterHotkeys, pauseHotkeys, resumeHotkeys, cliToggle, cliSend, cliStart, cliStop, cliCancel, startConversation, stopRecording, getConversationState, setConversationListener }

/** `onRecovered` runs when a recording outlived the window that was making it. */
export function initDictation(onRecovered: () => void): void {
  setRecorderGoneHandler(() => {
    void recorderGone().then((saved) => { if (saved) onRecovered() })
  })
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
