import { friendlyError } from '../src/shared/errorText'
import { vi, describe, it, expect, beforeEach } from 'vitest'

const { mockClick, mockNotificationShow, mockNotificationIsSupported, mockGetAllWindows } = vi.hoisted(() => {
  return {
    mockClick: { fn: (): void => {} },
    mockNotificationShow: vi.fn(),
    mockNotificationIsSupported: vi.fn(() => true),
    mockGetAllWindows: vi.fn(() => [])
  }
})

vi.mock('electron', () => ({
  Notification: class MockNotification {
    static isSupported = mockNotificationIsSupported
    title: string
    body: string
    constructor(opts: { title: string, body: string }) {
      this.title = opts.title
      this.body = opts.body
      mockNotificationShow(opts)
    }
    show = vi.fn()
    once = vi.fn((event: string, fn: () => void) => { if (event === 'click') mockClick.fn = fn })
  },
  BrowserWindow: {
    getAllWindows: () => mockGetAllWindows()
  }
}))

import {
  categorizeError,
  getErrorMessage,
  parseApiError,
  recordTranscriptionError,
  getRecentErrors,
  notifyError,
  notifyInfo,
  notifyTranscriptionFailure,
  handleCommandError,
  setErrorClickHandler,
  type WhisperioError
} from '../src/main/errorHandler'

/** What production does when a single provider fails: the provider records it, the chain owner notifies. */
function failProvider(error: Error, provider: string): void {
  notifyTranscriptionFailure([recordTranscriptionError(error, provider)])
}

describe('errorHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Clear the recent errors list by handling enough to cycle through
    // We access the module fresh each test via the imports
  })

  describe('categorizeError', () => {
    it('returns API_KEY_MISSING for status 401', () => {
      expect(categorizeError(401, '')).toBe('API_KEY_MISSING')
    })

    it('returns QUOTA_EXCEEDED for status 402', () => {
      expect(categorizeError(402, '')).toBe('QUOTA_EXCEEDED')
    })

    it('returns RATE_LIMITED for status 429', () => {
      expect(categorizeError(429, '')).toBe('RATE_LIMITED')
    })

    it('returns QUOTA_EXCEEDED when response body contains insufficient_quota', () => {
      expect(categorizeError(400, '{"error":{"code":"insufficient_quota"}}')).toBe('QUOTA_EXCEEDED')
    })

    it('returns TRANSCRIPTION_FAILED for other 4xx/5xx status codes', () => {
      expect(categorizeError(500, '')).toBe('TRANSCRIPTION_FAILED')
      expect(categorizeError(403, '')).toBe('TRANSCRIPTION_FAILED')
    })

    it('returns UNKNOWN when no status code and no matching body', () => {
      expect(categorizeError(null, 'some random error')).toBe('UNKNOWN')
    })
  })

  describe('getErrorMessage', () => {
    it('returns correct message for API_KEY_MISSING', () => {
      expect(getErrorMessage('API_KEY_MISSING')).toBe('Invalid API key. Check your settings.')
    })

    it('returns correct message for QUOTA_EXCEEDED', () => {
      expect(getErrorMessage('QUOTA_EXCEEDED')).toBe('API quota exceeded. Add more credits.')
    })

    it('returns correct message for RATE_LIMITED', () => {
      expect(getErrorMessage('RATE_LIMITED')).toBe('Rate limited. Please wait a moment.')
    })

    it('returns correct message for NETWORK_ERROR', () => {
      expect(getErrorMessage('NETWORK_ERROR')).toBe('Network error. Check your connection.')
    })

    it('returns fallback for TRANSCRIPTION_FAILED when provided', () => {
      expect(getErrorMessage('TRANSCRIPTION_FAILED', 'Custom fail')).toBe('Custom fail')
    })

    it('returns default message for TRANSCRIPTION_FAILED without fallback', () => {
      expect(getErrorMessage('TRANSCRIPTION_FAILED')).toBe('Transcription failed. Please try again.')
    })

    it('returns fallback for UNKNOWN when provided', () => {
      expect(getErrorMessage('UNKNOWN', 'Something broke')).toBe('Something broke')
    })

    it('returns default message for UNKNOWN without fallback', () => {
      expect(getErrorMessage('UNKNOWN')).toBe('An unexpected error occurred.')
    })
  })

  describe('parseApiError', () => {
    it('extracts status code and body from OpenAI API error', () => {
      const err = new Error('OpenAI API error 401: {"error":"unauthorized"}')
      const result = parseApiError(err)
      expect(result.statusCode).toBe(401)
      expect(result.responseBody).toBe('{"error":"unauthorized"}')
    })

    it('extracts status code and body from ElevenLabs API error', () => {
      const err = new Error('ElevenLabs API error 403: {"error":"forbidden"}')
      const result = parseApiError(err)
      expect(result.statusCode).toBe(403)
      expect(result.responseBody).toBe('{"error":"forbidden"}')
    })

    it('returns null statusCode for network errors', () => {
      const err = new Error('ECONNREFUSED')
      const result = parseApiError(err)
      expect(result.statusCode).toBeNull()
      expect(result.responseBody).toBe('ECONNREFUSED')
    })

    it('returns null statusCode for unknown errors', () => {
      const err = new Error('Something went wrong')
      const result = parseApiError(err)
      expect(result.statusCode).toBeNull()
      expect(result.responseBody).toBe('Something went wrong')
    })

    it('handles insufficient_quota in response body', () => {
      const err = new Error('OpenAI API error 402: {"error":{"code":"insufficient_quota"}}')
      const result = parseApiError(err)
      expect(result.statusCode).toBe(402)
      expect(result.responseBody).toContain('insufficient_quota')
    })

    // transcribe.ts (privacy hardening) now throws bodiless, colon-less messages.
    // These are the EXACT shapes production emits — they must still parse.
    it('extracts status code from a bodiless OpenAI API error', () => {
      const result = parseApiError(new Error('OpenAI API error 401'))
      expect(result.statusCode).toBe(401)
      expect(result.responseBody).toBe('')
    })

    it('extracts status code from a bodiless ElevenLabs API error', () => {
      const result = parseApiError(new Error('ElevenLabs API error 429'))
      expect(result.statusCode).toBe(429)
      expect(result.responseBody).toBe('')
    })
  })

  describe('a failed provider', () => {
    it('adds error to recent errors list', () => {
      const initialCount = getRecentErrors().length
      failProvider(new Error('OpenAI API error 401: unauthorized'), 'openai')
      expect(getRecentErrors().length).toBe(initialCount + 1)
    })

    it('creates error with correct category for 401', () => {
      failProvider(new Error('OpenAI API error 401: unauthorized'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('API_KEY_MISSING')
      expect(last.provider).toBe('openai')
      expect(last.message).toBe('OpenAI did not accept the API key. Check it in Settings, Providers.')
    })

    it('creates error with correct category for insufficient_quota', () => {
      failProvider(
        new Error('OpenAI API error 402: {"error":{"code":"insufficient_quota"}}'),
        'openai'
      )
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('QUOTA_EXCEEDED')
      expect(last.message).toBe('Your OpenAI account has no credit left.')
    })

    it('creates error with correct category for 429', () => {
      failProvider(new Error('OpenAI API error 429: rate limited'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('RATE_LIMITED')
    })

    it('detects missing API key errors', () => {
      failProvider(
        new Error('No OpenAI API key configured. Open Settings to set it.'),
        'openai'
      )
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('API_KEY_MISSING')
    })

    it('detects network errors', () => {
      failProvider(new Error('ECONNREFUSED'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('NETWORK_ERROR')
    })

    // Electron's net module (used by most STT providers) reports Chromium codes, and Node
    // reports errno codes the old list missed: offline users got the raw code instead of the
    // "check your connection" message.
    it.each([
      'net::ERR_INTERNET_DISCONNECTED',
      'net::ERR_NAME_NOT_RESOLVED',
      'net::ERR_CONNECTION_RESET',
      'net::ERR_NETWORK_CHANGED',
      'read ECONNRESET',
      'getaddrinfo EAI_AGAIN api.openai.com',
      'ETIMEDOUT',
      'ENOTFOUND',
      'fetch failed',
      'network down'
    ])('classifies "%s" as a network error with the connection message', (raw) => {
      failProvider(new Error(raw), 'openai')
      const last = getRecentErrors().at(-1)!
      expect(last.category).toBe('NETWORK_ERROR')
      expect(last.message).toBe(friendlyError(raw)) // what the history shows
      expect(last.message).toContain('Could not reach the provider')
      expect(last.rawError).toBe(raw)
    })

    it('an HTTP status still wins over network words in the message', () => {
      failProvider(new Error('OpenAI API error 429: network busy'), 'openai')
      expect(getRecentErrors().at(-1)!.category).toBe('RATE_LIMITED')
    })

    it('a provider timeout keeps its own message (not a connection error)', () => {
      failProvider(new Error('Replicate transcription request timed out after 55s'), 'replicate')
      const last = getRecentErrors().at(-1)!
      expect(last.category).toBe('UNKNOWN')
      expect(last.message).toBe('Replicate did not answer in time. Try again.')
    })

    // Regression: the privacy-hardened, bodiless production messages must still
    // map to actionable categories (previously fell through to UNKNOWN).
    it('categorizes a bodiless 401 as API_KEY_MISSING', () => {
      failProvider(new Error('OpenAI API error 401'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('API_KEY_MISSING')
      expect(last.message).toBe('OpenAI did not accept the API key. Check it in Settings, Providers.')
    })

    it('categorizes a bodiless 402 as QUOTA_EXCEEDED', () => {
      failProvider(new Error('OpenAI API error 402'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('QUOTA_EXCEEDED')
    })

    it('categorizes a bodiless 429 as RATE_LIMITED', () => {
      failProvider(new Error('ElevenLabs API error 429'), 'elevenlabs')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.category).toBe('RATE_LIMITED')
    })

    it('says which key is missing instead of calling it invalid', () => {
      failProvider(new Error('No OpenAI API key configured. Open Settings to set it.'), 'openai')
      expect(getRecentErrors().at(-1)).toMatchObject({
        category: 'API_KEY_MISSING',
        message: 'No OpenAI API key configured. Open Settings to set it.'
      })
    })

    it('a click on the notification opens the settings tab that helps', () => {
      const open = vi.fn()
      setErrorClickHandler(open)
      failProvider(new Error('OpenAI API error 401'), 'openai')
      mockClick.fn()
      notifyError('Microphone unavailable', 'No microphone found.', 'audio')
      mockClick.fn()
      expect(open.mock.calls).toEqual([['providers'], ['audio']])
    })

    it('fires a notification', () => {
      mockNotificationShow.mockClear()
      failProvider(new Error('OpenAI API error 401: unauthorized'), 'openai')
      expect(mockNotificationShow).toHaveBeenCalledWith({
        title: 'Transcription Error',
        body: 'OpenAI did not accept the API key. Check it in Settings, Providers.'
      })
    })

    it('includes timestamp and rawError', () => {
      const before = Date.now()
      failProvider(new Error('OpenAI API error 500: server error'), 'openai')
      const errors = getRecentErrors()
      const last = errors[errors.length - 1]
      expect(last.timestamp).toBeGreaterThanOrEqual(before)
      expect(last.rawError).toBe('OpenAI API error 500: server error')
    })
  })

  describe('recent errors list', () => {
    it('limits stored errors to MAX_RECENT_ERRORS (50)', () => {
      // Add 55 errors
      for (let i = 0; i < 55; i++) {
        failProvider(new Error(`OpenAI API error 500: error ${i}`), 'openai')
      }
      const errors = getRecentErrors()
      expect(errors.length).toBeLessThanOrEqual(50)
    })

    it('returns a copy of the errors array', () => {
      const errors1 = getRecentErrors()
      const errors2 = getRecentErrors()
      expect(errors1).not.toBe(errors2)
      expect(errors1).toEqual(errors2)
    })
  })

  describe('notifyTranscriptionFailure', () => {
    const live = { isDestroyed: () => false, webContents: { send: vi.fn() } }
    const dead = { isDestroyed: () => true, webContents: { send: vi.fn() } }
    const err = (message: string): WhisperioError =>
      ({ category: 'UNKNOWN', message, provider: 'openai', timestamp: 1 }) as WhisperioError

    it('an empty failure list shows nothing and broadcasts nothing', () => {
      mockGetAllWindows.mockReturnValue([live] as never)
      notifyTranscriptionFailure([])
      expect(mockNotificationShow).not.toHaveBeenCalled()
      expect(live.webContents.send).not.toHaveBeenCalled()
    })

    it('one notification with the primary message and the failed-provider count', () => {
      mockGetAllWindows.mockReturnValue([live] as never)
      notifyTranscriptionFailure([err('Key rejected'), err('Timed out')])
      expect(mockNotificationShow).toHaveBeenCalledTimes(1)
      expect(mockNotificationShow).toHaveBeenCalledWith({ title: 'Transcription Error', body: 'Key rejected (2 providers failed)' })
      expect(live.webContents.send).toHaveBeenCalledWith('errors:new', expect.objectContaining({ message: 'Key rejected (2 providers failed)' }))
    })

    it('says that the recording is not lost, when it is in the history', () => {
      notifyTranscriptionFailure([err('Key rejected.')], true)
      notifyTranscriptionFailure([err('Key rejected.'), err('Timed out')], true)
      expect(mockNotificationShow.mock.calls.map(([n]) => n.body)).toEqual([
        'Key rejected. The recording is kept in Recordings.',
        'Key rejected. (2 providers failed). The recording is kept in Recordings.'
      ])
    })

    it('a single failure has no count, and destroyed windows are skipped', () => {
      mockGetAllWindows.mockReturnValue([dead, live] as never)
      notifyTranscriptionFailure([err('Key rejected')])
      expect(mockNotificationShow).toHaveBeenCalledWith({ title: 'Transcription Error', body: 'Key rejected' })
      expect(dead.webContents.send).not.toHaveBeenCalled()
      expect(live.webContents.send).toHaveBeenCalledTimes(1)
    })
  })

  describe('handleCommandError', () => {
    it('a NotConfigured error is reported as a missing key, notified, recorded and broadcast', () => {
      const live = { isDestroyed: () => false, webContents: { send: vi.fn() } }
      mockGetAllWindows.mockReturnValue([live] as never)
      const e = Object.assign(new Error('No LLM provider configured'), { name: 'NotConfigured' })
      handleCommandError(e)
      expect(mockNotificationShow).toHaveBeenCalledWith({ title: 'Whisperio — Command mode', body: 'No LLM provider configured' })
      expect(getRecentErrors().at(-1)).toMatchObject({ category: 'API_KEY_MISSING', provider: 'command' })
      expect(live.webContents.send).toHaveBeenCalledWith('errors:new', expect.objectContaining({ category: 'API_KEY_MISSING' }))
    })

    it('any other error is UNKNOWN', () => {
      mockGetAllWindows.mockReturnValue([])
      handleCommandError(new Error('LLM returned nothing'))
      expect(getRecentErrors().at(-1)).toMatchObject({ category: 'UNKNOWN', message: 'LLM returned nothing', provider: 'command' })
    })
  })

  describe('notifyError', () => {
    it('creates and shows a Notification with given title and body', () => {
      mockNotificationShow.mockClear()
      notifyError('Test Title', 'Test Body')
      expect(mockNotificationShow).toHaveBeenCalledWith({
        title: 'Test Title',
        body: 'Test Body'
      })
    })

    it('does nothing when Notification is not supported', () => {
      mockNotificationIsSupported.mockReturnValue(false)
      mockNotificationShow.mockClear()
      notifyError('Title', 'Body')
      expect(mockNotificationShow).not.toHaveBeenCalled()
      mockNotificationIsSupported.mockReturnValue(true)
    })
  })

  describe('notifyInfo', () => {
    it('creates and shows a Notification with given title and body', () => {
      mockNotificationShow.mockClear()
      notifyInfo('Info Title', 'Info Body')
      expect(mockNotificationShow).toHaveBeenCalledWith({
        title: 'Info Title',
        body: 'Info Body'
      })
    })

    it('does nothing when Notification is not supported', () => {
      mockNotificationIsSupported.mockReturnValue(false)
      mockNotificationShow.mockClear()
      notifyInfo('Title', 'Body')
      expect(mockNotificationShow).not.toHaveBeenCalled()
      mockNotificationIsSupported.mockReturnValue(true)
    })
  })
})
