import { Notification, BrowserWindow } from 'electron'
import { friendlyError } from '../shared/errorText'

export type ErrorCategory =
  | 'API_KEY_MISSING'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'TRANSCRIPTION_FAILED'
  | 'UNKNOWN'

export interface WhisperioError {
  category: ErrorCategory
  message: string
  provider: string
  timestamp: number
  rawError?: string
}

const MAX_RECENT_ERRORS = 50
const recentErrors: WhisperioError[] = []

export function categorizeError(statusCode: number | null, responseBody: string): ErrorCategory {
  // Some providers report an empty account as 401 or 429.
  if (responseBody.includes('insufficient_quota')) return 'QUOTA_EXCEEDED'
  if (statusCode === 401) return 'API_KEY_MISSING'
  if (statusCode === 402) return 'QUOTA_EXCEEDED'
  if (statusCode === 429) return 'RATE_LIMITED'

  if (statusCode !== null && statusCode >= 400) return 'TRANSCRIPTION_FAILED'

  return 'UNKNOWN'
}

export function getErrorMessage(category: ErrorCategory, fallback?: string): string {
  switch (category) {
    case 'API_KEY_MISSING':
      return 'Invalid API key. Check your settings.'
    case 'QUOTA_EXCEEDED':
      return 'API quota exceeded. Add more credits.'
    case 'RATE_LIMITED':
      return 'Rate limited. Please wait a moment.'
    case 'NETWORK_ERROR':
      return 'Network error. Check your connection.'
    case 'TRANSCRIPTION_FAILED':
      return fallback || 'Transcription failed. Please try again.'
    default:
      return fallback || 'An unexpected error occurred.'
  }
}

export function parseApiError(error: Error): { statusCode: number | null, responseBody: string } {
  const message = error.message || ''

  // Match patterns like "OpenAI API error 401", "OpenAI API error 401: {...}"
  // or "ElevenLabs API error 403: {...}". The colon + body is OPTIONAL: the
  // privacy hardening in transcribe.ts now throws bodiless messages
  // ("OpenAI API error 401") to keep raw provider responses out of the error,
  // so a status-only message must still parse — otherwise every HTTP failure
  // (401/402/429) was miscategorized as UNKNOWN.
  const statusMatch = message.match(/API error (\d+)(?::\s*(.*))?/)
  if (statusMatch) {
    return {
      statusCode: parseInt(statusMatch[1], 10),
      responseBody: statusMatch[2] || ''
    }
  }

  return { statusCode: null, responseBody: message }
}

// Connection-level failures with no HTTP status. Electron's net module reports
// Chromium codes ("net::ERR_INTERNET_DISCONNECTED", "net::ERR_NAME_NOT_RESOLVED"),
// Node/fetch report errno codes ("ECONNRESET", "EAI_AGAIN") or "fetch failed".
const NETWORK_ERROR_MARKERS = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'net::ERR_', 'network', 'fetch failed']

function isNetworkFailure(text: string): boolean {
  return NETWORK_ERROR_MARKERS.some((m) => text.includes(m))
}

/** The same words as in the history (friendlyError); the category text only when there is nothing better. */
function explain(category: ErrorCategory, raw: string): string {
  const friendly = friendlyError(raw)
  return friendly !== raw ? friendly : getErrorMessage(category, raw)
}

function buildTranscriptionError(error: Error, provider: string): WhisperioError {
  const { statusCode, responseBody } = parseApiError(error)

  let category: ErrorCategory
  let missingKey = false

  // Check for missing API key errors thrown before the request
  if (error.message.includes('No') && error.message.includes('API key configured')) {
    category = 'API_KEY_MISSING'
    missingKey = true
  } else if (statusCode === null && !responseBody.includes('API error')) {
    // No HTTP status code and not an API error — likely a network issue
    if (isNetworkFailure(responseBody)) {
      category = 'NETWORK_ERROR'
    } else {
      category = categorizeError(statusCode, responseBody)
    }
  } else {
    category = categorizeError(statusCode, responseBody)
  }

  return {
    category,
    // A key that was never entered is not an "invalid" one: the original text names the provider.
    message: missingKey ? error.message : explain(category, error.message),
    provider,
    timestamp: Date.now(),
    rawError: error.message
  }
}

/** Pure mapping of a raw error to the friendly WhisperioError. No side effects. */
export function describeTranscriptionError(error: Error, provider: string): WhisperioError {
  return buildTranscriptionError(error, provider)
}

/**
 * Provider-level hook: map + RECORD (recent-errors list, log) and return the
 * friendly error, but do NOT notify. Provider code calls this from native
 * callbacks and then throws; whoever owns the call (the transcribeAudio chain
 * loop, which runs after an await and so is always in a known place) decides
 * whether the user hears about it.
 */
export function recordTranscriptionError(error: Error, provider: string): WhisperioError {
  const whisperioError = buildTranscriptionError(error, provider)
  addRecentError(whisperioError)
  console.error(`[Whisperio] ${provider} error [${whisperioError.category}]: ${error.message}`)
  return whisperioError
}

/** False: nowhere. True: in the history. */
export type KeptWhere = boolean | 'bar'

/**
 * One notification for a failed provider chain: the primary (first) failure's
 * friendly message, plus a count when more than one provider failed. `kept`: the
 * recording is in the history or waits on the bar, so nothing is lost.
 */
export function notifyTranscriptionFailure(errors: WhisperioError[], kept: KeptWhere = false): void {
  const primary = errors[0]
  if (!primary) return
  const message =
    errors.length > 1 ? `${primary.message} (${errors.length} providers failed)` : primary.message
  const where = kept === 'bar' ? 'The recording is not saved. Choose Try again or Save on the bar.' : 'The recording is kept in Recordings.'
  notifyError('Transcription Error', kept ? `${message.replace(/([^.!?])$/, '$1.')} ${where}` : message)
  emitErrorToRenderer({ ...primary, message })
}

// COMMAND mode (v1.7 — dictation/hotkeyManager.ts's 'command' DictationState):
// surfaces a command-mode rewrite failure (most commonly transcribe.ts's
// NotConfiguredError, when no LLM provider is set up) the same way a
// transcription error is surfaced — a native Notification plus an
// `errors:new` broadcast the overlay/renderer can render — without routing
// through parseApiError/categorizeError, since there's no HTTP response here
// to parse.
export function handleCommandError(error: Error): void {
  const whisperioError: WhisperioError = {
    category: error.name === 'NotConfigured' ? 'API_KEY_MISSING' : 'UNKNOWN',
    message: error.message,
    provider: 'command',
    timestamp: Date.now(),
    rawError: error.message
  }

  addRecentError(whisperioError)
  notifyError('Whisperio — Command mode', error.message, 'ai')
  emitErrorToRenderer(whisperioError)

  console.error(`[Whisperio] Command mode error: ${error.message}`)
}

function addRecentError(error: WhisperioError): void {
  recentErrors.push(error)
  if (recentErrors.length > MAX_RECENT_ERRORS) {
    recentErrors.shift()
  }
}

export function getRecentErrors(): WhisperioError[] {
  return [...recentErrors]
}

/** Settings tab that fixes the problem; a click on the notification opens it. */
export type ErrorFixTab = 'providers' | 'ai' | 'audio' | 'hotkeys'
let openSettings: (tab: ErrorFixTab) => void = () => {}
/** Wired by main/index.ts, so this module does not have to know about windows. */
export function setErrorClickHandler(open: (tab: ErrorFixTab) => void): void {
  openSettings = open
}

// Electron drops the click event of a notification that was garbage collected.
const shown = new Set<Notification>()

export function notifyError(title: string, body: string, fixTab: ErrorFixTab = 'providers'): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title, body })
  const forget = (): void => { shown.delete(notification) }
  shown.add(notification)
  notification.once('click', () => { forget(); openSettings(fixTab) })
  notification.once('close', forget)
  notification.show()
  // Some Linux desktops never report "close".
  if (shown.size > 20) shown.delete(shown.values().next().value!)
}

export function notifyInfo(title: string, body: string): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title, body })
  notification.show()
}

function emitErrorToRenderer(error: WhisperioError): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('errors:new', error)
    }
  }
}
