import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// --- Electron mocks ---
const mockRegister = vi.fn()
const mockUnregister = vi.fn()
const mockUnregisterAll = vi.fn()
const mockIsRegistered = vi.fn()
const mockIpcOn = vi.fn()
const mockIpcHandle = vi.fn()
const mockIpcRemoveListener = vi.fn()
const mockIpcRemoveHandler = vi.fn()

const mockClipboardReadText = vi.fn(() => '')

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/mock/userData')
  },
  globalShortcut: {
    register: (...args: unknown[]) => mockRegister(...args),
    unregister: (...args: unknown[]) => mockUnregister(...args),
    unregisterAll: (...args: unknown[]) => mockUnregisterAll(...args),
    isRegistered: (...args: unknown[]) => mockIsRegistered(...args)
  },
  ipcMain: {
    on: (...args: unknown[]) => mockIpcOn(...args),
    handle: (...args: unknown[]) => mockIpcHandle(...args),
    removeListener: (...args: unknown[]) => mockIpcRemoveListener(...args),
    removeHandler: (...args: unknown[]) => mockIpcRemoveHandler(...args)
  },
  clipboard: {
    readText: (...args: unknown[]) => mockClipboardReadText(...args)
  },
  Notification: class MockNotification {
    static isSupported = vi.fn(() => false)
    show = vi.fn()
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [])
  }
}))

// --- fs mock (needed by settingsManager, transitively imported) ---
vi.mock('fs', () => ({
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => '{}'),
  writeFileSync: vi.fn()
}))

// --- Overlay mocks ---
const mockShowOverlay = vi.fn()
const mockHideOverlay = vi.fn()
const mockGetOverlayWindow = vi.fn()
const mockEnsureOverlayReady = vi.fn()
const mockBroadcastToOverlays = vi.fn()
const mockSendToPrimaryOverlay = vi.fn()

vi.mock('../src/main/dictation/overlayWindow', () => ({
  showOverlay: (...args: unknown[]) => mockShowOverlay(...args),
  hideOverlay: (...args: unknown[]) => mockHideOverlay(...args),
  getOverlayWindow: (...args: unknown[]) => mockGetOverlayWindow(...args),
  ensureOverlayReady: (...args: unknown[]) => mockEnsureOverlayReady(...args),
  broadcastToOverlays: (...args: unknown[]) => mockBroadcastToOverlays(...args),
  sendToPrimaryOverlay: (...args: unknown[]) => mockSendToPrimaryOverlay(...args)
}))

// --- AutoPaste mocks ---
const mockAutoPaste = vi.fn()
const mockPinned = {
  supported: true,
  deliver: vi.fn((): string => 'none'),
  isForeground: vi.fn(() => true),
  status: vi.fn((): { title: string } | null => null),
  toggleForeground: vi.fn((): string => 'ignored')
}
const mockReportPinnedBlocked = vi.fn()
const mockCaptureTargetWindow = vi.fn()
const mockRestoreTargetWindow = vi.fn()
const mockSendEnter = vi.fn()
const mockFocusKeeper = { remember: vi.fn(), giveBack: vi.fn() }

vi.mock('../src/main/dictation/autoPaste', () => ({
  autoPaste: (...args: unknown[]) => mockAutoPaste(...args),
  pinnedWindow: mockPinned,
  reportPinnedBlocked: (...args: unknown[]) => mockReportPinnedBlocked(...args),
  captureTargetWindow: (...args: unknown[]) => mockCaptureTargetWindow(...args),
  restoreTargetWindow: (...args: unknown[]) => mockRestoreTargetWindow(...args),
  focusKeeper: mockFocusKeeper,
  sendEnter: (...args: unknown[]) => mockSendEnter(...args)
}))

// --- settingsManager mock (configurable per test) ---
interface MockSettings {
  dictationHotkey: string
  dictateAndSendHotkey: string
  outputRecordingHotkey: string
  commandHotkey: string
  hotkeyMode?: 'toggle' | 'hold'
  pinWindowHotkey?: string
  dictateAlwaysSends?: boolean
  liveTranscription?: boolean
  liveTranscriptionHotkey?: string
}
let mockSettings: MockSettings
const mockLoadSettings = vi.fn(() => mockSettings)
const mockSaveSettings = vi.fn()

vi.mock('../src/main/settingsManager', () => ({
  loadSettings: (...args: unknown[]) => mockLoadSettings(...args),
  saveSettings: (...args: unknown[]) => mockSaveSettings(...args)
}))

// --- COMMAND mode mocks (transcribe.ts's rewrite entrypoint + error surfacing) ---
const mockRewriteClipboardForCommand = vi.fn()

vi.mock('../src/main/transcribe', () => ({
  rewriteClipboardForCommand: (...args: unknown[]) => mockRewriteClipboardForCommand(...args)
}))

const mockHandleCommandError = vi.fn()
const mockNotifyInfo = vi.fn()

vi.mock('../src/main/errorHandler', () => ({
  notifyInfo: (...args: unknown[]) => mockNotifyInfo(...args),
  handleCommandError: (...args: unknown[]) => mockHandleCommandError(...args)
}))

// --- keyHold mock (hold-to-talk release watcher) ---
const mockWatchKeyRelease = vi.fn()

vi.mock('../src/main/dictation/keyHold', () => ({
  watchKeyRelease: (...args: unknown[]) => mockWatchKeyRelease(...args),
  setKeyHoldNotifier: vi.fn()
}))

// --- Fresh module per test (resets module-level state) ---
type HotkeyModule = typeof import('../src/main/dictation/hotkeyManager')

const mockOverlayWebContents = { send: vi.fn() }
const mockOverlayWin = {
  isDestroyed: vi.fn(() => false),
  webContents: mockOverlayWebContents
}

describe('hotkeyManager', () => {
  let mod: HotkeyModule

  afterEach(() => {
    vi.useRealTimers()
  })

  beforeEach(async () => {
    vi.clearAllMocks()

    // Default mock behaviors
    mockRegister.mockReturnValue(true)
    mockIsRegistered.mockReturnValue(false)
    mockGetOverlayWindow.mockReturnValue(mockOverlayWin)
    mockEnsureOverlayReady.mockResolvedValue(mockOverlayWin)
    mockPinned.deliver.mockReturnValue('none')
    mockAutoPaste.mockResolvedValue(undefined)
    mockOverlayWin.isDestroyed.mockReturnValue(false)

    // Default: no custom hotkeys configured (falls back to candidates)
    mockSettings = {
      dictationHotkey: '',
      dictateAndSendHotkey: '',
      outputRecordingHotkey: '',
      commandHotkey: ''
    }
    mockClipboardReadText.mockReturnValue('')
    mockRewriteClipboardForCommand.mockReset()

    // Fresh module — resets `state` and `activeHotkey`
    vi.resetModules()
    mod = await import('../src/main/dictation/hotkeyManager')
  })

  it('starts in idle state', () => {
    expect(mod.getState()).toBe('idle')
  })

  it('transitions idle -> recording -> transcribing', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate() // idle -> recording
    expect(mod.getState()).toBe('recording')

    await activate() // recording -> transcribing
    expect(mod.getState()).toBe('transcribing')
  })

  it('force-resets from transcribing state', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    await activate() // -> idle (force reset)

    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  it('force-resets from pasting state', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing

    // Make autoPaste hang so we stay in pasting
    let resolveAutoPaste!: () => void
    mockAutoPaste.mockImplementation(() => new Promise<void>((r) => (resolveAutoPaste = r)))

    const resultPromise = handleResult({}, 'text')
    // setState('pasting') runs synchronously before await autoPaste
    expect(mod.getState()).toBe('pasting')

    await activate() // -> idle (force reset)
    expect(mod.getState()).toBe('idle')

    resolveAutoPaste()
    await resultPromise
  })

  it('cancel returns to idle', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate() // -> recording
    expect(mod.getState()).toBe('recording')

    const cancelFn = (
      mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[]
    )[1] as () => void
    cancelFn()

    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  it('empty text result goes to idle without paste', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing

    await handleResult({}, '')
    expect(mod.getState()).toBe('idle')
    expect(mockAutoPaste).not.toHaveBeenCalled()
  })

  it('text result triggers pasting -> autoPaste -> idle', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing

    await handleResult({}, 'Hello world')
    expect(mockAutoPaste).toHaveBeenCalledWith('Hello world')
    expect(mod.getState()).toBe('idle')
  })

  it('pastes a result whose session id matches the current session', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    const deactivateCall = mockSendToPrimaryOverlay.mock.calls.find(
      (c) => c[0] === 'dictation:deactivate'
    ) as unknown[]
    const sessionId = deactivateCall[1] as number

    await handleResult({}, 'Hello', sessionId)
    expect(mockAutoPaste).toHaveBeenCalledWith('Hello')
    expect(mod.getState()).toBe('idle')
  })

  it('drops a stale transcription result after force-reset (no autopaste into wrong window)', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    const deactivateCall = mockSendToPrimaryOverlay.mock.calls.find(
      (c) => c[0] === 'dictation:deactivate'
    ) as unknown[]
    const staleSessionId = deactivateCall[1] as number

    await activate() // -> idle (user gives up, force-reset; session invalidated)
    expect(mod.getState()).toBe('idle')

    // The abandoned transcription finally resolves carrying the OLD session id.
    await handleResult({}, 'sensitive dictated text', staleSessionId)

    // Must be dropped — never pasted into whatever window now has focus.
    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mod.getState()).toBe('idle')
  })

  it('registerHotkey tries candidates in order until one succeeds', () => {
    mockRegister.mockReturnValueOnce(false).mockReturnValueOnce(true)

    mod.registerHotkey()

    expect(mockRegister).toHaveBeenCalledTimes(2)
    expect(mockRegister.mock.calls[0][0]).toBe('Ctrl+Shift+Space')
    expect(mockRegister.mock.calls[1][0]).toBe('Alt+Shift+Space')
    expect(mod.getActiveHotkey()).toBe('Alt+Shift+Space')
  })

  it('unregisterHotkey clears everything', () => {
    mod.registerHotkey()
    mod.unregisterHotkey()

    expect(mockUnregister).toHaveBeenCalledWith('Ctrl+Shift+Space')
    expect(mockIpcRemoveListener).toHaveBeenCalledWith('dictation:cancel', expect.any(Function))
    expect(mockIpcRemoveHandler).toHaveBeenCalledWith('dictation:result')
    expect(mod.getActiveHotkey()).toBeNull()
  })

  // --- registration: custom hotkeys & branches ---

  it('registers a custom dictation hotkey when configured', () => {
    mockSettings.dictationHotkey = 'Cmd+Shift+H'
    mod.registerHotkey()

    expect(mockRegister).toHaveBeenCalledWith('Cmd+Shift+H', expect.any(Function))
    expect(mod.getActiveHotkey()).toBe('Cmd+Shift+H')
  })

  it('falls back to candidates when custom dictation hotkey returns false', () => {
    mockSettings.dictationHotkey = 'Bad+Combo'
    // First call (custom) -> false, then candidate -> true
    mockRegister.mockReturnValueOnce(false).mockReturnValueOnce(true)

    mod.registerHotkey()

    expect(mockRegister.mock.calls[0][0]).toBe('Bad+Combo')
    expect(mockRegister.mock.calls[1][0]).toBe('Ctrl+Shift+Space')
    expect(mod.getActiveHotkey()).toBe('Ctrl+Shift+Space')
  })

  it('falls back to candidates when custom dictation hotkey throws', () => {
    mockSettings.dictationHotkey = 'Throws'
    mockRegister.mockImplementationOnce(() => {
      throw new Error('invalid accelerator')
    })

    mod.registerHotkey()

    // custom threw, then candidate registered
    expect(mockRegister.mock.calls[0][0]).toBe('Throws')
    expect(mod.getActiveHotkey()).toBe('Ctrl+Shift+Space')
  })

  it('registers dictate-and-send and output hotkeys when configured', () => {
    mockSettings.dictateAndSendHotkey = 'Cmd+Shift+S'
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'

    mod.registerHotkey()

    expect(mockRegister).toHaveBeenCalledWith('Cmd+Shift+S', expect.any(Function))
    expect(mockRegister).toHaveBeenCalledWith('Cmd+Shift+O', expect.any(Function))
    expect(mod.getActiveSendHotkey()).toBe('Cmd+Shift+S')
  })

  it('warns but does not throw when send/output hotkeys fail to register', () => {
    mockSettings.dictateAndSendHotkey = 'Cmd+Shift+S'
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'
    // candidate (true), send (false), output (false)
    mockRegister
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)

    mod.registerHotkey()

    expect(mod.getActiveSendHotkey()).toBeNull()
  })

  it('catches errors thrown while registering send/output hotkeys', () => {
    mockSettings.dictateAndSendHotkey = 'Cmd+Shift+S'
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'
    // candidate ok, send throws, output throws
    mockRegister
      .mockReturnValueOnce(true)
      .mockImplementationOnce(() => {
        throw new Error('bad send')
      })
      .mockImplementationOnce(() => {
        throw new Error('bad output')
      })

    expect(() => mod.registerHotkey()).not.toThrow()
    expect(mod.getActiveSendHotkey()).toBeNull()
  })

  it('logs an error when all candidate hotkeys fail', () => {
    mockRegister.mockReturnValue(false)
    mod.registerHotkey()

    expect(mockRegister).toHaveBeenCalledTimes(3)
    expect(mod.getActiveHotkey()).toBeNull()
  })

  // --- activate edge cases ---

  it('does nothing when overlay is not ready on activate', async () => {
    mockEnsureOverlayReady.mockResolvedValueOnce(null)
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate()

    expect(mod.getState()).toBe('idle')
    expect(mockShowOverlay).not.toHaveBeenCalled()
  })

  it('recovers to idle when activate throws', async () => {
    mockEnsureOverlayReady.mockRejectedValueOnce(new Error('boom'))
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate()

    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  it('registers Escape cancel shortcut when recording starts', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    mockRegister.mockClear()

    await activate() // -> recording

    expect(mockRegister).toHaveBeenCalledWith('Escape', expect.any(Function))
  })

  it('does not re-register Escape when already registered', async () => {
    mockIsRegistered.mockReturnValue(true) // Escape already registered
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    mockRegister.mockClear()

    await activate() // -> recording

    expect(mockRegister).not.toHaveBeenCalledWith('Escape', expect.any(Function))
  })

  // --- dictate-and-send flow ---

  it('activateAndSend sends Enter after paste', async () => {
    vi.useFakeTimers()
    mockSettings.dictateAndSendHotkey = 'Cmd+Shift+S'
    mod.registerHotkey()

    const sendCall = mockRegister.mock.calls.find((c) => c[0] === 'Cmd+Shift+S') as unknown[]
    const activateAndSend = sendCall[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activateAndSend() // -> recording
    await activateAndSend() // -> transcribing

    const resultPromise = handleResult({}, 'send me')
    // flush the 100ms delay before Enter
    await vi.runAllTimersAsync()
    await resultPromise

    expect(mockAutoPaste).toHaveBeenCalledWith('send me')
    expect(mockSendEnter).toHaveBeenCalled()
    expect(mod.getState()).toBe('idle')
    vi.useRealTimers()
  })

  it('does not send Enter for a normal dictation result', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    await handleResult({}, 'plain text')

    expect(mockSendEnter).not.toHaveBeenCalled()
  })

  describe('dictate-and-send Enter flag does not leak across sessions', () => {
    function resultHandler(): (event: unknown, text: string) => Promise<void> {
      return (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (
        event: unknown,
        text: string
      ) => Promise<void>
    }

    it('send -> force-reset -> normal dictation presses no Enter', async () => {
      mod.registerHotkey()
      await mod.cliSend() // recording, send armed
      await mod.cliToggle() // transcribing
      await mod.cliToggle() // force-reset
      expect(mod.getState()).toBe('idle')
      await mod.cliToggle()
      await mod.cliToggle()
      await resultHandler()({}, 'normal')
      expect(mockAutoPaste).toHaveBeenCalledWith('normal')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('send -> watchdog fires -> next dictation presses no Enter', async () => {
      vi.useFakeTimers()
      mod.registerHotkey()
      await mod.cliSend()
      await mod.cliToggle()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mod.getState()).toBe('idle')
      await mod.cliToggle()
      await mod.cliToggle()
      await resultHandler()({}, 'after watchdog')
      await vi.runAllTimersAsync()
      expect(mockAutoPaste).toHaveBeenCalledWith('after watchdog')
      expect(mockSendEnter).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('send -> cancel -> next dictation presses no Enter', async () => {
      mod.registerHotkey()
      await mod.cliSend()
      mod.cliCancel()
      await mod.cliToggle()
      await mod.cliToggle()
      await resultHandler()({}, 'after cancel')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('send normal flow still presses Enter exactly once', async () => {
      vi.useFakeTimers()
      mod.registerHotkey()
      await mod.cliSend()
      await mod.cliToggle()
      const p = resultHandler()({}, 'go')
      await vi.runAllTimersAsync()
      await p
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
    })
  })

  it('handleResult swallows autoPaste errors and returns to idle', async () => {
    mockAutoPaste.mockRejectedValueOnce(new Error('paste failed'))
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    await handleResult({}, 'will fail')

    expect(mod.getState()).toBe('idle')
  })

  // --- output recording flow ---

  it('activateOutput drives recording -> transcribing and force-reset', async () => {
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'
    mod.registerHotkey()
    const outCall = mockRegister.mock.calls.find((c) => c[0] === 'Cmd+Shift+O') as unknown[]
    const activateOutput = outCall[1] as () => Promise<void>

    await activateOutput() // -> recording
    expect(mod.getState()).toBe('recording')
    expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:activate-output', expect.any(Number))

    await activateOutput() // -> transcribing
    expect(mod.getState()).toBe('transcribing')
    // deactivate now carries the session id so the renderer can echo it back
    // and stale results can be dropped.
    expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:deactivate', expect.any(Number))

    await activateOutput() // -> idle (force reset from transcribing)
    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  it('activateOutput does nothing when overlay not ready', async () => {
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'
    mockEnsureOverlayReady.mockResolvedValueOnce(null)
    mod.registerHotkey()
    const outCall = mockRegister.mock.calls.find((c) => c[0] === 'Cmd+Shift+O') as unknown[]
    const activateOutput = outCall[1] as () => Promise<void>

    await activateOutput()
    expect(mod.getState()).toBe('idle')
  })

  it('activateOutput recovers to idle when it throws', async () => {
    mockSettings.outputRecordingHotkey = 'Cmd+Shift+O'
    mockEnsureOverlayReady.mockRejectedValueOnce(new Error('boom'))
    mod.registerHotkey()
    const outCall = mockRegister.mock.calls.find((c) => c[0] === 'Cmd+Shift+O') as unknown[]
    const activateOutput = outCall[1] as () => Promise<void>

    await activateOutput()
    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  // --- Escape cancel during recording ---

  it('Escape cancel during recording unregisters Escape and resets', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    await activate() // -> recording

    // The cancel handler registered for Escape
    const escCall = mockRegister.mock.calls.find((c) => c[0] === 'Escape') as unknown[]
    const cancelFn = escCall[1] as () => void

    mockIsRegistered.mockReturnValue(true) // Escape is registered
    cancelFn()

    expect(mockUnregister).toHaveBeenCalledWith('Escape')
    expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:cancel')
    expect(mod.getState()).toBe('idle')
  })

  // --- transcribe safety timeout ---

  it('transcribe timeout force-resets to idle after 60s', async () => {
    vi.useFakeTimers()
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    expect(mod.getState()).toBe('transcribing')

    await vi.advanceTimersByTimeAsync(60_000)

    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
    expect(mockRestoreTargetWindow).toHaveBeenCalled()
    vi.useRealTimers()
  })

  describe('transcription watchdog', () => {
    async function toTranscribing(): Promise<void> {
      vi.useFakeTimers()
      mod.registerHotkey()
      const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
      await activate()
      await activate()
      expect(mod.getState()).toBe('transcribing')
    }

    it('activity extends the idle window', async () => {
      const { noteTranscriptionActivity } = await import('../src/main/dictation/watchdog')
      await toTranscribing()
      await vi.advanceTimersByTimeAsync(50_000)
      noteTranscriptionActivity()
      await vi.advanceTimersByTimeAsync(50_000) // 100 s total > old 60 s cap
      expect(mod.getState()).toBe('transcribing')
      vi.useRealTimers()
    })

    it('fires after 60 s without activity and notifies the user', async () => {
      await toTranscribing()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mod.getState()).toBe('idle')
      expect(mockNotifyInfo).toHaveBeenCalledWith(
        'Whisperio',
        'Transcription took too long and was cancelled'
      )
      vi.useRealTimers()
    })

    it('fires at the absolute cap even with continuous activity', async () => {
      const { noteTranscriptionActivity } = await import('../src/main/dictation/watchdog')
      await toTranscribing()
      for (let t = 0; t < 6 * 60_000; t += 30_000) {
        expect(mod.getState()).toBe('transcribing')
        noteTranscriptionActivity()
        await vi.advanceTimersByTimeAsync(30_000)
      }
      expect(mod.getState()).toBe('idle')
      expect(mockNotifyInfo).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
    })

    it('drops a result that arrives after the watchdog fired', async () => {
      await toTranscribing()
      const handleResult = (
        mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
      )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>
      const sid = mockSendToPrimaryOverlay.mock.calls.find(
        (c) => c[0] === 'dictation:deactivate'
      )![1] as number
      await vi.advanceTimersByTimeAsync(60_000)
      await handleResult({}, 'late text', sid)
      expect(mockAutoPaste).not.toHaveBeenCalled()
      vi.useRealTimers()
    })
  })

  // --- pause / resume / re-register ---

  it('pauseHotkeys unregisters all active hotkeys', () => {
    mockSettings.dictationHotkey = 'A'
    mockSettings.dictateAndSendHotkey = 'B'
    mockSettings.outputRecordingHotkey = 'C'
    mod.registerHotkey()
    mockUnregister.mockClear()

    mod.pauseHotkeys()

    expect(mockUnregister).toHaveBeenCalledWith('A')
    expect(mockUnregister).toHaveBeenCalledWith('B')
    expect(mockUnregister).toHaveBeenCalledWith('C')
  })

  it('resumeHotkeys re-registers all active hotkeys', () => {
    mockSettings.dictationHotkey = 'A'
    mockSettings.dictateAndSendHotkey = 'B'
    mockSettings.outputRecordingHotkey = 'C'
    mod.registerHotkey()
    mockRegister.mockClear()

    mod.resumeHotkeys()

    expect(mockRegister).toHaveBeenCalledWith('A', expect.any(Function))
    expect(mockRegister).toHaveBeenCalledWith('B', expect.any(Function))
    expect(mockRegister).toHaveBeenCalledWith('C', expect.any(Function))
  })

  it('reRegisterHotkeys unregisters then registers again', () => {
    mod.registerHotkey()
    mockUnregisterAll.mockClear()

    mod.reRegisterHotkeys()

    // unregisterHotkey removed the ipc handler, registerHotkey re-added it
    expect(mockUnregisterAll).toHaveBeenCalled()
    expect(mockIpcRemoveHandler).toHaveBeenCalledWith('dictation:result')
    expect(mod.getActiveHotkey()).toBe('Ctrl+Shift+Space')
  })

  it('unregisterHotkey clears send and output hotkeys too', () => {
    mockSettings.dictateAndSendHotkey = 'B'
    mockSettings.outputRecordingHotkey = 'C'
    mod.registerHotkey()
    mod.unregisterHotkey()

    expect(mockUnregister).toHaveBeenCalledWith('B')
    expect(mockUnregister).toHaveBeenCalledWith('C')
    expect(mod.getActiveSendHotkey()).toBeNull()
  })

  // --- COMMAND mode (v1.7) ---

  describe('pinned window delivery', () => {
    async function dictate(accel: string, text: string): Promise<void> {
      const press = mockRegister.mock.calls.find((c) => c[0] === accel)![1] as () => Promise<void>
      await press()
      await press()
      const handle = mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result')![1] as (
        e: unknown,
        t: string
      ) => Promise<void>
      await handle({}, text)
    }
    beforeEach(() => {
      mockSettings.dictateAndSendHotkey = 'F7'
      mockPinned.deliver.mockReturnValue('ready')
      mockPinned.isForeground.mockReturnValue(true)
      mockAutoPaste.mockResolvedValue(true)
    })

    it('pastes into the pinned window instead of restoring the locked one', async () => {
      mod.registerHotkey()
      await dictate('F7', 'to the pin')
      expect(mockRestoreTargetWindow).not.toHaveBeenCalled()
      expect(mockAutoPaste).toHaveBeenCalledWith('to the pin', { canType: expect.any(Function) })
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it.each(['missing', 'failed'])('never pastes elsewhere when the pinned window is %s', async (result) => {
      mockPinned.deliver.mockReturnValue(result)
      mod.registerHotkey()
      await dictate('F7', 'secret')
      expect(mockAutoPaste).not.toHaveBeenCalled()
      expect(mockSendEnter).not.toHaveBeenCalled()
      expect(mockReportPinnedBlocked).toHaveBeenCalledWith('secret')
      expect(mod.getState()).toBe('idle')
    })

    it('presses no Enter when the pinned window lost focus after the paste', async () => {
      mockPinned.isForeground.mockReturnValue(false)
      mod.registerHotkey()
      await dictate('F7', 'hello')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('reports a blocked paste when focus moved before the keystroke', async () => {
      mockPinned.isForeground.mockReturnValue(false)
      mockAutoPaste.mockResolvedValue(false)
      mod.registerHotkey()
      await dictate('F7', 'hello')
      expect(mockReportPinnedBlocked).toHaveBeenCalledWith('hello')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('registers the pin hotkey and toggles the pin with it', () => {
      mockSettings.pinWindowHotkey = 'F6'
      mockPinned.toggleForeground.mockReturnValue('pinned')
      mockPinned.status.mockReturnValue({ title: 'Chat' })
      mod.registerHotkey()
      ;(mockRegister.mock.calls.find((c) => c[0] === 'F6')![1] as () => void)()
      expect(mockNotifyInfo).toHaveBeenCalledWith('Whisperio', 'Pinned: Chat')
      mod.pauseHotkeys()
      mod.resumeHotkeys()
      mod.unregisterHotkey()
      expect(mockUnregister).toHaveBeenCalledWith('F6')
    })
  })

  describe('always send after dictating', () => {
    const handlerFor = (accel: string): (() => Promise<void>) =>
      mockRegister.mock.calls.find((c) => c[0] === accel)![1] as () => Promise<void>
    async function result(text: string): Promise<void> {
      const handle = mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result')![1] as (
        e: unknown,
        t: string
      ) => Promise<void>
      await handle({}, text)
    }
    beforeEach(() => {
      mockSettings.dictateAlwaysSends = true
      mockSettings.commandHotkey = 'F9'
      mockSettings.outputRecordingHotkey = 'F10'
      mockRewriteClipboardForCommand.mockResolvedValue({ ok: true, text: 'rewritten' })
      mockClipboardReadText.mockReturnValue('clip')
    })

    it('presses Enter after an ordinary dictation', async () => {
      mod.registerHotkey()
      await handlerFor('Ctrl+Shift+Space')()
      await handlerFor('Ctrl+Shift+Space')()
      await result('hello')
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it.each(['F9', 'F10'])('leaves command mode and system audio alone (%s)', async (accel) => {
      mod.registerHotkey()
      await handlerFor(accel)()
      await handlerFor(accel)()
      await result('hello')
      expect(mockAutoPaste).toHaveBeenCalled()
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('does not apply to sessions started or stopped by a whisperio:// link', async () => {
      mod.registerHotkey()
      await mod.cliStart(true)
      await mod.cliStop()
      await result('started by link')
      await handlerFor('Ctrl+Shift+Space')()
      await mod.cliStop(true)
      await result('stopped by link')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('applies to local --toggle', async () => {
      mod.registerHotkey()
      await mod.cliToggle()
      await mod.cliToggle()
      await result('cli')
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it('does nothing when switched off', async () => {
      mockSettings.dictateAlwaysSends = false
      mod.registerHotkey()
      await handlerFor('Ctrl+Shift+Space')()
      await handlerFor('Ctrl+Shift+Space')()
      await result('hello')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })
  })

  describe('overlay info', () => {
    const lastInfo = (): Record<string, unknown> =>
      mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:overlay-info').at(-1)![1]
    const live = (...args: unknown[]): void =>
      (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:capture-live')![1] as (...a: unknown[]) => void)(
        {},
        ...args
      )

    it('starts without a name and takes the real microphone once capture is live', async () => {
      mod.registerHotkey()
      await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
      expect(lastInfo()).toMatchObject({ sourceName: '', live: false, stopHotkey: 'Ctrl+Shift+Space' })
      const sessionId = mockSendToPrimaryOverlay.mock.calls.find((c) => c[0] === 'dictation:activate')![1]
      live(sessionId, 'Blue Yeti')
      expect(lastInfo()).toMatchObject({ sourceName: 'Blue Yeti', live: true, stopHotkey: 'Ctrl+Shift+Space' })
    })

    it('ignores a report from an older session', async () => {
      mod.registerHotkey()
      await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
      live(-1, 'stale')
      expect(lastInfo()).toMatchObject({ sourceName: '', live: false })
    })

    it('says that the recording will send Enter', async () => {
      mockSettings.dictateAlwaysSends = true
      mod.registerHotkey()
      await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
      expect(lastInfo()).toMatchObject({ autoSend: true })
    })
  })

  describe('live transcription', () => {
    const handlerFor = (accel: string): (() => Promise<void>) =>
      mockRegister.mock.calls.find((c) => c[0] === accel)![1] as () => Promise<void>
    const ipc = (channel: string): ((...a: unknown[]) => Promise<void>) =>
      mockIpcHandle.mock.calls.find((c) => c[0] === channel)![1] as (...a: unknown[]) => Promise<void>
    const press = (): Promise<void> => handlerFor('Ctrl+Shift+Space')()
    const sessionId = (): number =>
      mockSendToPrimaryOverlay.mock.calls.find((c) => c[0] === 'dictation:activate')![1] as number
    const pastes = (): unknown[] => mockAutoPaste.mock.calls.map((c) => c[0])

    beforeEach(() => {
      mockSettings.liveTranscription = true
      mockAutoPaste.mockResolvedValue(true)
    })

    it('tells the overlay to record live and pastes chunks while recording', async () => {
      mod.registerHotkey()
      await press()
      expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:activate', sessionId(), true)
      await ipc('dictation:live-chunk')({}, 'first part', sessionId())
      expect(pastes()).toEqual(['first part '])
      expect(mod.getState()).toBe('recording')
    })

    it('finishes with the last chunk and sends Enter once', async () => {
      mockSettings.dictateAlwaysSends = true
      mod.registerHotkey()
      await press()
      await ipc('dictation:live-chunk')({}, 'one', sessionId())
      expect(mockSendEnter).not.toHaveBeenCalled()
      await press()
      await ipc('dictation:result')({}, 'two', sessionId())
      expect(pastes()).toEqual(['one ', 'two'])
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
      expect(mod.getState()).toBe('idle')
    })

    it('sends Enter even when the last chunk is silent, but only if something was pasted', async () => {
      mockSettings.dictateAlwaysSends = true
      mod.registerHotkey()
      await press()
      await ipc('dictation:live-chunk')({}, 'all of it', sessionId())
      await press()
      await ipc('dictation:result')({}, '', sessionId())
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it('Escape keeps what was pasted and drops later chunks', async () => {
      mod.registerHotkey()
      await press()
      const id = sessionId()
      await ipc('dictation:live-chunk')({}, 'kept', id)
      handlerFor('Escape')()
      await ipc('dictation:live-chunk')({}, 'dropped', id)
      await ipc('dictation:result')({}, 'dropped too', id)
      expect(pastes()).toEqual(['kept '])
      expect(mod.getState()).toBe('idle')
    })

    it('keeps all blocked text together on the clipboard and never sends', async () => {
      mockSettings.dictateAlwaysSends = true
      mockPinned.deliver.mockReturnValue('missing')
      mod.registerHotkey()
      await press()
      await ipc('dictation:live-chunk')({}, 'a', sessionId())
      mockPinned.deliver.mockReturnValue('ready')
      await press()
      await ipc('dictation:result')({}, 'b', sessionId())
      expect(mockReportPinnedBlocked).toHaveBeenLastCalledWith('a b')
      expect(mockAutoPaste).not.toHaveBeenCalled()
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('ignores chunks when the setting is off', async () => {
      mockSettings.liveTranscription = false
      mod.registerHotkey()
      await press()
      await ipc('dictation:live-chunk')({}, 'x', sessionId())
      expect(mockAutoPaste).not.toHaveBeenCalled()
    })

    it('the shortcut flips the setting', () => {
      mockSettings.liveTranscriptionHotkey = 'F5'
      mod.registerHotkey()
      void handlerFor('F5')()
      expect(mockSaveSettings).toHaveBeenCalledWith({ liveTranscription: false })
      mod.pauseHotkeys()
      mod.resumeHotkeys()
      mod.unregisterHotkey()
      expect(mockUnregister).toHaveBeenCalledWith('F5')
    })
  })

  describe('stop is always available', () => {
    const handlerFor = (accel: string): (() => Promise<void>) =>
      mockRegister.mock.calls.find((c) => c[0] === accel)![1] as () => Promise<void>
    const ipcOn = (channel: string): (() => void) =>
      mockIpcOn.mock.calls.find((c) => c[0] === channel)![1] as () => void

    it('a media-key dictation hotkey gets a keyboard backup that stops the recording', async () => {
      mockSettings.dictationHotkey = 'MediaPlayPause'
      mod.registerHotkey()
      await handlerFor('MediaPlayPause')() // headset starts
      expect(mod.getState()).toBe('recording')
      await handlerFor('Ctrl+Shift+Space')() // headset went silent: keyboard stops
      expect(mod.getState()).toBe('transcribing')
      expect(mockBroadcastToOverlays).toHaveBeenCalledWith(
        'dictation:overlay-info',
        expect.objectContaining({ stopHotkey: 'MediaPlayPause or Ctrl+Shift+Space' })
      )
    })

    it('the backup skips shortcuts assigned elsewhere and is unregistered with the rest', () => {
      mockSettings.dictationHotkey = 'MediaPlayPause'
      mockSettings.dictateAndSendHotkey = 'Ctrl+Shift+Space'
      mod.registerHotkey()
      expect(mockRegister.mock.calls.filter((c) => c[0] === 'Ctrl+Shift+Space')).toHaveLength(1)
      mod.unregisterHotkey()
      expect(mockUnregister).toHaveBeenCalledWith('Alt+Shift+Space')
    })

    it('a keyboard dictation hotkey gets no backup', () => {
      mockSettings.dictationHotkey = 'F8'
      mod.registerHotkey()
      expect(mockRegister.mock.calls.map((c) => c[0])).toEqual(['F8'])
    })

    it('the overlay Stop button transcribes, Cancel discards, Stop while idle does nothing', async () => {
      mod.registerHotkey()
      ipcOn('dictation:stop')()
      expect(mod.getState()).toBe('idle')
      const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
      await activate()
      ipcOn('dictation:stop')()
      expect(mod.getState()).toBe('transcribing')
      expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:deactivate', expect.any(Number))
      expect(mockFocusKeeper.giveBack).toHaveBeenCalled()
      ipcOn('dictation:cancel')()
      expect(mod.getState()).toBe('idle')
    })
  })

  it('registers the command hotkey when configured', () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()

    expect(mockRegister).toHaveBeenCalledWith('Ctrl+Shift+C', expect.any(Function))
    expect(mod.getActiveCommandHotkey()).toBe('Ctrl+Shift+C')
  })

  it('does not register a command hotkey when left empty', () => {
    mod.registerHotkey()
    expect(mod.getActiveCommandHotkey()).toBeNull()
  })

  it('activateCommand drives idle -> command -> transcribing, sending activate/deactivate like normal dictation', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>

    await activateCommand() // -> command
    expect(mod.getState()).toBe('command')
    // Reuses the SAME recording-start event as normal dictation — no
    // renderer changes needed to capture the spoken instruction.
    expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:activate', expect.any(Number))

    await activateCommand() // -> transcribing
    expect(mod.getState()).toBe('transcribing')
    expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:deactivate', expect.any(Number))
  })

  it('the plain dictation hotkey stops a command session instead of discarding it', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const activate = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+Space') as unknown[]
    const activateFn = activate[1] as () => Promise<void>

    await activateCommand() // -> command
    expect(mod.getState()).toBe('command')

    await activateFn() // second key: stop and transcribe
    expect(mod.getState()).toBe('transcribing')
    expect(mockHideOverlay).not.toHaveBeenCalled()
  })

  it('command-mode result rewrites the clipboard instead of pasting the spoken words', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('Dear team, we ship tomorrow.')
    mockRewriteClipboardForCommand.mockResolvedValue({ text: 'Dear team, we will ship tomorrow.', ok: true })
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activateCommand() // -> command
    await activateCommand() // -> transcribing

    await handleResult({}, 'make this more formal')

    expect(mockRewriteClipboardForCommand).toHaveBeenCalledWith(
      'Dear team, we ship tomorrow.',
      'make this more formal'
    )
    // The REWRITTEN text is pasted — never the spoken instruction itself.
    expect(mockAutoPaste).toHaveBeenCalledWith('Dear team, we will ship tomorrow.')
    expect(mockAutoPaste).not.toHaveBeenCalledWith('make this more formal')
    expect(mod.getState()).toBe('idle')
  })

  it('command mode surfaces an error and leaves the clipboard untouched when the clipboard is empty', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('')
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activateCommand()
    await activateCommand()
    await handleResult({}, 'make this more formal')

    expect(mockRewriteClipboardForCommand).not.toHaveBeenCalled()
    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mockHandleCommandError).toHaveBeenCalledWith(expect.any(Error))
    expect(mod.getState()).toBe('idle')
  })

  it('command mode surfaces a NotConfigured-style error and does not paste when no LLM provider is reachable', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('some text to rewrite')
    const notConfigured = new Error('No AI provider is set up for command-mode rewriting.')
    notConfigured.name = 'NotConfigured'
    mockRewriteClipboardForCommand.mockRejectedValue(notConfigured)
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activateCommand()
    await activateCommand()
    await handleResult({}, 'make this more formal')

    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mockHandleCommandError).toHaveBeenCalledWith(notConfigured)
    expect(mod.getState()).toBe('idle')
  })

  it('command mode leaves the clipboard unchanged (no paste) when the rewrite is rejected (ok: false)', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('original clipboard text')
    mockRewriteClipboardForCommand.mockResolvedValue({ text: 'original clipboard text', ok: false })
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string, sessionId?: number) => Promise<void>

    await activateCommand()
    await activateCommand()
    await handleResult({}, 'make this more formal')

    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mockHandleCommandError).toHaveBeenCalled()
    expect(mod.getState()).toBe('idle')
  })

  it('a normal (non-command) dictation result still pastes the spoken words directly', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()
    const activate = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+Space') as unknown[]
    const activateFn = activate[1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activateFn() // -> recording (NOT command)
    await activateFn() // -> transcribing
    await handleResult({}, 'hello world')

    expect(mockRewriteClipboardForCommand).not.toHaveBeenCalled()
    expect(mockAutoPaste).toHaveBeenCalledWith('hello world')
  })

  it('pauseHotkeys/resumeHotkeys include the command hotkey', () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()
    mockUnregister.mockClear()
    mod.pauseHotkeys()
    expect(mockUnregister).toHaveBeenCalledWith('Ctrl+Shift+C')

    mockRegister.mockClear()
    mod.resumeHotkeys()
    expect(mockRegister).toHaveBeenCalledWith('Ctrl+Shift+C', expect.any(Function))
  })
  describe('CLI control entry points', () => {
    it('cliStart starts only from idle', async () => {
      await mod.cliStart()
      expect(mod.getState()).toBe('recording')
      await mod.cliStart() // already recording: no-op (must not stop)
      expect(mod.getState()).toBe('recording')
    })

    it('cliStop stops only a recording', async () => {
      await mod.cliStop() // idle: no-op
      expect(mod.getState()).toBe('idle')
      expect(mockEnsureOverlayReady).not.toHaveBeenCalled()
      await mod.cliStart()
      await mod.cliStop()
      expect(mod.getState()).toBe('transcribing')
      await mod.cliStop() // transcribing: no-op (no force reset)
      expect(mod.getState()).toBe('transcribing')
    })

    it('cliStop ends a command-mode session', async () => {
      mockSettings.commandHotkey = 'Ctrl+Shift+C'
      mod.registerHotkey()
      const fn = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C')![1] as () => Promise<void>
      await fn()
      expect(mod.getState()).toBe('command')
      await mod.cliStop()
      expect(mod.getState()).toBe('transcribing')
    })

    it('cliToggle toggles idle -> recording -> transcribing', async () => {
      await mod.cliToggle()
      expect(mod.getState()).toBe('recording')
      await mod.cliToggle()
      expect(mod.getState()).toBe('transcribing')
    })

    it('cliSend behaves like toggle and sends Enter after paste', async () => {
      mod.registerHotkey()
      const handleResult = (
        mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
      )[1] as (event: unknown, text: string) => Promise<void>
      await mod.cliSend()
      expect(mod.getState()).toBe('recording')
      await mod.cliToggle()
      await handleResult({}, 'hello')
      expect(mockSendEnter).toHaveBeenCalled()
    })

    it('cliCancel is a no-op when idle', () => {
      mod.cliCancel()
      expect(mockHideOverlay).not.toHaveBeenCalled()
      expect(mockSendToPrimaryOverlay).not.toHaveBeenCalled()
    })

    it('cliStart is a no-op while transcribing (does not force-reset)', async () => {
      await mod.cliStart()
      await mod.cliStop()
      expect(mod.getState()).toBe('transcribing')
      mockEnsureOverlayReady.mockClear()
      await mod.cliStart()
      expect(mod.getState()).toBe('transcribing')
      expect(mockEnsureOverlayReady).not.toHaveBeenCalled()
    })

    it('cliStop is a no-op in pasting state', async () => {
      await mod.cliStart()
      await mod.cliStop()
      mod.registerHotkey()
      const h = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (
        event: unknown,
        text: string
      ) => Promise<void>
      let finishPaste: () => void = () => {}
      mockAutoPaste.mockImplementation(() => new Promise<void>((r) => { finishPaste = r }))
      const p = h({}, 'hello')
      await Promise.resolve()
      expect(mod.getState()).toBe('pasting')
      await mod.cliStop()
      expect(mod.getState()).toBe('pasting')
      finishPaste()
      await p
      expect(mod.getState()).toBe('idle')
    })

    it('cliToggle force-resets a stuck transcribing state like the hotkey does', async () => {
      await mod.cliToggle()
      await mod.cliToggle()
      expect(mod.getState()).toBe('transcribing')
      await mod.cliToggle()
      expect(mod.getState()).toBe('idle')
      expect(mockRestoreTargetWindow).toHaveBeenCalled()
    })

    it('cliSend while idle starts a session whose result presses Enter, but plain toggle afterwards does not', async () => {
      mod.registerHotkey()
      const h = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (
        event: unknown,
        text: string
      ) => Promise<void>
      await mod.cliSend()
      await mod.cliToggle()
      await h({}, 'one')
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
      mockSendEnter.mockClear()
      await mod.cliToggle()
      await mod.cliToggle()
      await h({}, 'two')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('cliCancel cancels a transcribing session', async () => {
      await mod.cliStart()
      await mod.cliStop()
      expect(mod.getState()).toBe('transcribing')
      mod.cliCancel()
      expect(mod.getState()).toBe('idle')
    })

    it('cliCancel cancels a command-mode session', async () => {
      mockSettings.commandHotkey = 'Ctrl+Shift+C'
      mod.registerHotkey()
      const fn = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C')![1] as () => Promise<void>
      await fn()
      expect(mod.getState()).toBe('command')
      mod.cliCancel()
      expect(mod.getState()).toBe('idle')
    })

    it('cliCancel cancels an active recording', async () => {
      await mod.cliStart()
      mod.cliCancel()
      expect(mod.getState()).toBe('idle')
      expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:cancel')
      expect(mockHideOverlay).toHaveBeenCalled()
    })
  })

  describe('hold-to-talk mode', () => {
    let fallback: () => void = () => {}
    let release: () => void
    const cancelWatch = vi.fn()

    beforeEach(() => {
      vi.useFakeTimers()
      release = () => {}
      cancelWatch.mockReset()
      mockWatchKeyRelease.mockReset()
      mockWatchKeyRelease.mockImplementation(
        (_accel: string, cb: () => void, opts?: { onFallback?: () => void }) => {
          release = cb
          fallback = opts?.onFallback ?? (() => {})
          return cancelWatch
        }
      )
      mockSettings.hotkeyMode = 'hold'
    })
    afterEach(() => vi.useRealTimers())

    async function setup(): Promise<() => Promise<void>> {
      mod.registerHotkey()
      return mockRegister.mock.calls[0][1] as () => Promise<void>
    }

    it('watcher fallback keeps recording in toggle semantics: overlay hint updated, next press stops', async () => {
      const activate = await setup()
      await activate()
      expect(mod.getState()).toBe('recording')
      mockBroadcastToOverlays.mockClear()
      fallback()
      expect(mod.getState()).toBe('recording')
      expect(mockBroadcastToOverlays).toHaveBeenCalledWith(
        'dictation:overlay-info',
        expect.objectContaining({ hold: false })
      )
      // an auto-repeat guard must no longer swallow the press: second tap stops
      await activate()
      expect(mod.getState()).toBe('transcribing')
    })

    it('press starts recording and watches for release; release stops', async () => {
      const activate = await setup()
      await activate()
      expect(mod.getState()).toBe('recording')
      expect(mockWatchKeyRelease).toHaveBeenCalledWith('Ctrl+Shift+Space', expect.any(Function), expect.any(Object))
      vi.advanceTimersByTime(600)
      release()
      expect(mod.getState()).toBe('transcribing')
      expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:deactivate', expect.any(Number))
    })

    it('broadcasts hold flag in overlay-info (true only where hold is supported)', async () => {
      const activate = await setup()
      await activate()
      expect(mockBroadcastToOverlays).toHaveBeenCalledWith(
        'dictation:overlay-info',
        expect.objectContaining({ hold: process.platform === 'win32' || process.platform === 'darwin' })
      )
    })

    it('ignores auto-repeat presses while held', async () => {
      const activate = await setup()
      await activate()
      await activate()
      await activate()
      expect(mod.getState()).toBe('recording')
    })

    it('treats a very short hold as a cancel', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(50)
      release()
      expect(mod.getState()).toBe('idle')
      expect(mockSendToPrimaryOverlay).toHaveBeenCalledWith('dictation:cancel')
    })

    it('ignores a queued press right after release, but not a later one', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(600)
      release()
      expect(mod.getState()).toBe('transcribing')
      vi.advanceTimersByTime(100)
      await activate() // queued auto-repeat: must not force-reset
      expect(mod.getState()).toBe('transcribing')
      vi.advanceTimersByTime(400)
      await activate() // deliberate later press: force-reset as before
      expect(mod.getState()).toBe('idle')
    })

    it('cancels the watcher on cancel()', async () => {
      const activate = await setup()
      await activate()
      const cancelFn = (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[])[1] as () => void
      cancelFn()
      expect(cancelWatch).toHaveBeenCalled()
      expect(mod.getState()).toBe('idle')
    })

    it('cancels the watcher on unregisterHotkey', async () => {
      const activate = await setup()
      await activate()
      mod.unregisterHotkey()
      expect(cancelWatch).toHaveBeenCalled()
    })

    it('falls back to toggle when hold detection is unavailable', async () => {
      mockWatchKeyRelease.mockReturnValue(null)
      const activate = await setup()
      await activate()
      expect(mod.getState()).toBe('recording')
      await activate()
      expect(mod.getState()).toBe('transcribing')
    })

    it('toggle mode never starts a watcher', async () => {
      mockSettings.hotkeyMode = 'toggle'
      const activate = await setup()
      await activate()
      expect(mockWatchKeyRelease).not.toHaveBeenCalled()
    })

    it('a second release callback after the first (state no longer recording) is a no-op', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(600)
      release()
      expect(mod.getState()).toBe('transcribing')
      const deactivateCalls = (): number =>
        mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:deactivate').length
      expect(deactivateCalls()).toBe(1)
      release() // stray late callback
      expect(deactivateCalls()).toBe(1)
      expect(mod.getState()).toBe('transcribing')
    })

    it('a release belonging to an invalidated session does not stop the new recording', async () => {
      const activate = await setup()
      await activate()
      const staleRelease = release
      vi.advanceTimersByTime(600)
      const cancelFn = (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[])[1] as () => void
      cancelFn()
      expect(mod.getState()).toBe('idle')
      await activate()
      expect(mod.getState()).toBe('recording')
      vi.advanceTimersByTime(600)
      staleRelease() // old watcher firing late
      expect(mod.getState()).toBe('recording')
    })

    it('release stops listening for Escape (unregisters the temporary cancel shortcut)', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(600)
      mockUnregister.mockClear()
      mockIsRegistered.mockReturnValue(true) // Escape is registered while recording
      release()
      expect(mockUnregister).toHaveBeenCalledWith('Escape')
    })

    it('a cancelled short hold does not set the post-release ignore window', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(50)
      release()
      expect(mod.getState()).toBe('idle')
      await activate() // immediate new press must start a fresh recording
      expect(mod.getState()).toBe('recording')
    })

    it('a press long after a hold release force-resets and does not restart the watcher', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(600)
      release()
      vi.advanceTimersByTime(5000)
      mockWatchKeyRelease.mockClear()
      await activate()
      expect(mod.getState()).toBe('idle')
      expect(mockWatchKeyRelease).not.toHaveBeenCalled()
    })

    it('the output-recording hotkey stays toggle-only in hold mode (no watcher)', async () => {
      mockSettings.outputRecordingHotkey = 'Ctrl+Alt+O'
      mod.registerHotkey()
      const out = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Alt+O')![1] as () => Promise<void>
      await out()
      expect(mod.getState()).toBe('recording')
      expect(mockWatchKeyRelease).not.toHaveBeenCalled()
      await out()
      expect(mod.getState()).toBe('transcribing')
    })

    it('CLI start in hold mode behaves as toggle (no release watcher)', async () => {
      await mod.cliStart()
      expect(mod.getState()).toBe('recording')
      expect(mockWatchKeyRelease).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(mod.getState()).toBe('recording')
      await mod.cliStop()
      expect(mod.getState()).toBe('transcribing')
      expect(mockWatchKeyRelease).not.toHaveBeenCalled()
    })

    it('applies hold to the dictate-and-send hotkey', async () => {
      mockSettings.dictateAndSendHotkey = 'Ctrl+Alt+S'
      mod.registerHotkey()
      const send = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Alt+S')![1] as () => Promise<void>
      await send()
      expect(mockWatchKeyRelease).toHaveBeenCalledWith('Ctrl+Alt+S', expect.any(Function), expect.any(Object))
    })
  })
})
