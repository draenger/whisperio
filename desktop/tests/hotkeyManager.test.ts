import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { pathToFileURL } from 'url'
import { resolve } from 'path'

/** IPC event as sent by one of the app's own windows. */
const OWN_FRAME = {
  senderFrame: { url: pathToFileURL(resolve(__dirname, '../src/renderer/dictation/overlay.html')).href }
}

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

// Presses follow each other at once here; keyRepeat.test.ts looks at a held key.
vi.mock('../src/main/dictation/keyRepeat', () => ({ withoutKeyRepeat: (action: unknown) => action }))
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
const mockFocusOverlay = vi.fn()
const mockUnfocusOverlay = vi.fn()

vi.mock('../src/main/recordingDrafts', () => ({ startDraft: vi.fn(), dropDraft: (...a: unknown[]) => mockDropDraft(...a), releaseDraft: vi.fn(), recoverDraft: vi.fn(async () => false) }))
const mockDropDraft = vi.fn()

vi.mock('../src/main/dictation/overlayWindow', () => ({
  showOverlay: (...args: unknown[]) => mockShowOverlay(...args),
  hideOverlay: (...args: unknown[]) => mockHideOverlay(...args),
  getOverlayWindow: (...args: unknown[]) => mockGetOverlayWindow(...args),
  ensureOverlayReady: (...args: unknown[]) => mockEnsureOverlayReady(...args),
  broadcastToOverlays: (...args: unknown[]) => {
    mockBroadcastToOverlays(...args)
    // This bar is on screen at once (tests/micInvariant.test.ts has the slow ones).
    const info = args[1] as { sessionId?: number } | null
    if (args[0] === 'dictation:overlay-info' && info?.sessionId !== undefined) {
      const shown = mockIpcOn.mock.calls.findLast((c) => c[0] === 'dictation:bar-shown')?.[1] as (e: unknown, id: number) => void
      shown?.(OWN_FRAME, info.sessionId)
    }
  },
  sendToPrimaryOverlay: (...args: unknown[]) => mockSendToPrimaryOverlay(...args),
  isRecorder: () => true,
  focusOverlay: (...args: unknown[]) => mockFocusOverlay(...args),
  unfocusOverlay: (...args: unknown[]) => mockUnfocusOverlay(...args),
  replaceRecorder: vi.fn()
}))

// --- AutoPaste mocks ---
const mockAutoPaste = vi.fn()
const mockCaptureTargetWindow = vi.fn()
const mockRestoreTargetWindow = vi.fn()
const mockSendEnter = vi.fn()
const mockGoBackTo = vi.fn()

vi.mock('../src/main/dictation/autoPaste', () => ({
  autoPaste: (...args: unknown[]) => mockAutoPaste(...args),
  captureTargetWindow: (...args: unknown[]) => mockCaptureTargetWindow(...args),
  restoreTargetWindow: (...args: unknown[]) => mockRestoreTargetWindow(...args),
  sendEnter: (...args: unknown[]) => mockSendEnter(...args),
  goBackTo: (...args: unknown[]) => mockGoBackTo(...args)
}))

// --- settingsManager mock (configurable per test) ---
interface MockSettings {
  dictationHotkey: string
  dictateAndSendHotkey: string
  outputRecordingHotkey: string
  commandHotkey: string
  hotkeyMode?: 'toggle' | 'hold'
}
let mockSettings: MockSettings
const mockLoadSettings = vi.fn(() => mockSettings)

vi.mock('../src/main/settingsManager', () => ({
  loadSettings: (...args: unknown[]) => mockLoadSettings(...args)
}))

// --- COMMAND mode mocks (transcribe.ts's rewrite entrypoint + error surfacing) ---
const mockRewriteClipboardForCommand = vi.fn()

vi.mock('../src/main/transcribe', () => ({ canTranscribe: () => true,
  rewriteClipboardForCommand: (...args: unknown[]) => mockRewriteClipboardForCommand(...args)
}))

const mockHandleCommandError = vi.fn()
const mockNotifyInfo = vi.fn()

const mockNotifyError = vi.fn()
vi.mock('../src/main/errorHandler', () => ({ notifyError: (...args: unknown[]) => mockNotifyError(...args),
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

  /** What the bar was told to show in place of "Transcribing...". */
  const notices = (): unknown[] =>
    mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:overlay-info' && typeof c[1]?.notice === 'string').map((c) => c[1].notice)

  /** A person who means it: one press, the question on the bar, and another press. */
  async function pressTwice(press: () => Promise<void>): Promise<void> {
    if (!vi.isFakeTimers()) vi.useFakeTimers()
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(1000)
      await press()
    }
    vi.advanceTimersByTime(250)
  }

  describe('Undo after Escape', () => {
    const TARGET = { hwnd: 7, pid: 70 }
    const on = (name: string): ((e: unknown, ...a: unknown[]) => unknown) => mockIpcOn.mock.calls.findLast((c) => c[0] === name)![1] as never
    const sent = (name: string): unknown[][] => mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === name)
    const offered = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:undo-offer').at(-1)?.[1]
    let press: () => Promise<void>
    const record = async (ms: number): Promise<void> => {
      await press()
      on('dictation:mic-live')(OWN_FRAME, true)
      vi.advanceTimersByTime(ms)
    }
    beforeEach(() => {
      vi.useFakeTimers()
      mockCaptureTargetWindow.mockReturnValue(TARGET)
      mod.registerHotkey()
      press = mockRegister.mock.calls[0][1] as () => Promise<void>
    })
    afterEach(() => { mockCaptureTargetWindow.mockReset() })

    it('keeps the recording only in the window, and transcribes it after all for the window where it began', async () => {
      await record(5000)
      on('dictation:cancel')(OWN_FRAME)
      expect(mod.getState()).toBe('idle')
      expect(offered()).toBe(true)
      expect(mockDropDraft).toHaveBeenCalled() // nothing stays on disk
      expect(mockSendToPrimaryOverlay.mock.calls.map((c) => c[0]).indexOf('dictation:set-aside')).toBeLessThan(mockSendToPrimaryOverlay.mock.calls.map((c) => c[0]).indexOf('dictation:cancel'))

      on('dictation:undo-cancel')(OWN_FRAME)
      expect(mod.getState()).toBe('transcribing')
      const id = sent('dictation:undo').at(-1)![1] as number
      const result = mockIpcHandle.mock.calls.findLast((c) => c[0] === 'dictation:result')![1] as (e: unknown, t: string, id: number) => Promise<void>
      await result(OWN_FRAME, 'Hello', id)
      expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.objectContaining({ target: TARGET, onlyInTarget: true }))
      on('dictation:undo-cancel')(OWN_FRAME)
      expect(sent('dictation:undo')).toHaveLength(1)
    })

    it('after six seconds, or with the next dictation, it is gone', async () => {
      await record(5000)
      on('dictation:cancel')(OWN_FRAME)
      vi.advanceTimersByTime(6100)
      expect([offered(), sent('dictation:forget').length]).toEqual([false, 1])
      on('dictation:undo-cancel')(OWN_FRAME)
      expect(mod.getState()).toBe('idle')

      vi.advanceTimersByTime(1000)
      await record(5000)
      on('dictation:cancel')(OWN_FRAME)
      vi.advanceTimersByTime(1000)
      await press()
      expect([offered(), sent('dictation:forget').length]).toEqual([false, 2])
    })

    it('also with the key for the bar, which goes back to the other programs afterwards', async () => {
      const keyOnBar = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:bar-key').at(-1)?.[1]
      mockRegister.mockReturnValue(true)
      await record(5000)
      on('dictation:cancel')(OWN_FRAME)
      expect(keyOnBar()).toBe('Ctrl+Alt+Enter')
      ;(mockRegister.mock.calls.findLast((c) => c[0] === 'Ctrl+Alt+Enter')![1] as () => void)()
      expect(sent('dictation:undo')).toHaveLength(1)
      expect([mod.getState(), keyOnBar(), offered()]).toEqual(['transcribing', null, false])
      on('dictation:cancel')(OWN_FRAME)

      vi.advanceTimersByTime(1000)
      await record(5000)
      on('dictation:cancel')(OWN_FRAME)
      expect(keyOnBar()).toBe('Ctrl+Alt+Enter')
      vi.advanceTimersByTime(6100)
      expect(keyOnBar()).toBeNull()
    })

    it('is not offered for a recording under two seconds, or once the text is being made', async () => {
      await record(1500)
      on('dictation:cancel')(OWN_FRAME)
      expect(offered()).toBeUndefined()
      vi.advanceTimersByTime(1000)
      await record(5000)
      await press()
      on('dictation:cancel')(OWN_FRAME)
      expect(offered()).toBeUndefined()
    })
  })

  describe('silence', () => {
    const stop = (why?: string): void => (mockIpcOn.mock.calls.findLast((c) => c[0] === 'dictation:stop') as unknown[] as [string, (e: unknown, why?: string) => void])[1](OWN_FRAME, why)
    const begin = async (): Promise<void> => {
      mod.registerHotkey()
      await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
      expect(mod.getState()).toBe('recording')
    }

    it('ends a dictation like a press, but never adds the Enter of "Always press Enter"', async () => {
      Object.assign(mockSettings, { dictateAlwaysSends: true })
      mockCaptureTargetWindow.mockReturnValue({ hwnd: 7, pid: 70 })
      await begin()
      stop('silence')
      expect(mod.getState()).toBe('transcribing')
      const id = mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:deactivate').at(-1)![1]
      const result = mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result')![1] as (e: unknown, t: string, id: unknown) => Promise<void>
      await result(OWN_FRAME, 'Hello', id)
      expect(mockAutoPaste).toHaveBeenCalled()
      expect(mockSendEnter).not.toHaveBeenCalled()
      mockCaptureTargetWindow.mockReset()
    })

    it('"dictate and send" gives the text without Enter too, and the bar says so; a press still sends', async () => {
      mockSettings.dictateAndSendHotkey = 'Ctrl+Alt+S'
      mockSendEnter.mockReset().mockReturnValue(true)
      mod.registerHotkey()
      const send = mockRegister.mock.calls.findLast((c) => c[0] === 'Ctrl+Alt+S')![1] as () => Promise<void>
      const result = async (): Promise<void> => {
        const id = mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:deactivate').at(-1)![1]
        const give = mockIpcHandle.mock.calls.findLast((c) => c[0] === 'dictation:result')![1] as (e: unknown, t: string, id: unknown) => Promise<void>
        await give(OWN_FRAME, 'Hello', id)
      }
      mockAutoPaste.mockReset().mockResolvedValue(true)
      await send()
      stop('silence')
      expect(mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:overlay-info').at(-1)![1]).toMatchObject({ bySilence: true, enterLeftOut: true })
      await result()
      expect(mockAutoPaste).toHaveBeenCalledTimes(1)
      expect(mockSendEnter).not.toHaveBeenCalled()

      await new Promise((r) => setTimeout(r, 450)) // not a double tap
      await send()
      stop()
      await result()
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it('tells the bar before it ends and why it ended, but not while the key is held', async () => {
      const soon = (left: unknown): void => (mockIpcOn.mock.calls.findLast((c) => c[0] === 'dictation:silence') as unknown[] as [string, (e: unknown, left: unknown) => void])[1](OWN_FRAME, left)
      const told = (): unknown[] => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:overlay-info').map((c) => c[1])
      await begin()
      soon(2)
      expect(told().at(-1)).toEqual({ endsIn: 2 })
      soon('x')
      expect(told().at(-1)).toEqual({ endsIn: null })
      stop('silence')
      expect(told().at(-1)).toMatchObject({ bySilence: true })
      mod.cliCancel()
      mockSettings.hotkeyMode = 'hold'
      mockWatchKeyRelease.mockReturnValue(() => {})
      await begin()
      const before = told().length
      soon(2)
      expect(told()).toHaveLength(before)
    })

    it('does nothing while the key is held, and in a conversation; the Stop button still works', async () => {
      mockSettings.hotkeyMode = 'hold'
      mockWatchKeyRelease.mockReturnValue(() => {})
      await begin()
      stop('silence')
      expect(mod.getState()).toBe('recording')
      stop()
      expect(mod.getState()).toBe('transcribing')
      mod.cliCancel()
      await mod.startConversation()
      stop('silence')
      expect(mod.getConversationState().active).toBe(true)
    })
  })

  describe('"Paste while I speak"', () => {
    const START = { hwnd: 7, pid: 70 }
    const ELSEWHERE = { hwnd: 9, pid: 90 }
    const on = (name: string): ((e: unknown, ...a: unknown[]) => unknown) =>
      (mockIpcOn.mock.calls.findLast((c) => c[0] === name) ?? mockIpcHandle.mock.calls.findLast((c) => c[0] === name))![1] as never
    const activated = (): unknown[] => mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:activate').at(-1)!
    const session = (): number => activated()[1] as number
    const piece = (text: string): Promise<string> => mod.acceptPiece(session(), async ({ onAsk }) => { onAsk('groq'); return text })
    const pastes = (): unknown[] => mockAutoPaste.mock.calls.map((c) => c[0])
    const finish = (text: string, reason?: string, id = session()): Promise<unknown> => on('dictation:result')(OWN_FRAME, text, id, reason) as Promise<unknown>
    let press: () => Promise<void>
    const begin = async (): Promise<void> => {
      mod.registerHotkey()
      press = mockRegister.mock.calls.findLast((c) => typeof c[1] === 'function')![1] as () => Promise<void>
      await press()
      on('dictation:mic-live')(OWN_FRAME, true)
    }
    const settled = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(10) }

    beforeEach(() => {
      vi.useFakeTimers()
      mockSettings.dictateAndSendHotkey = mockSettings.outputRecordingHotkey = mockSettings.commandHotkey = ''
      Object.assign(mockSettings, { livePaste: true })
      mockCaptureTargetWindow.mockReset().mockReturnValue(START)
      mockAutoPaste.mockReset().mockResolvedValue(true)
      mockSendEnter.mockReset().mockReturnValue(true)
    })
    afterEach(() => { mockCaptureTargetWindow.mockReset() })

    it('pastes each piece only into the window where it began, and the last one at the end', async () => {
      await begin()
      expect(activated()[2]).toBe(true)
      expect(await piece('One.')).toBe('One.')
      await settled()
      expect(mockAutoPaste).toHaveBeenLastCalledWith('One. ', expect.objectContaining({ target: START, onlyInTarget: true, stayInFront: true }))
      vi.advanceTimersByTime(4000)
      await press()
      await finish('Two.')
      expect(pastes()).toEqual(['One. ', 'Two.'])
      expect(mockAutoPaste.mock.calls[1][1]).toMatchObject({ target: START, onlyInTarget: true })
      expect(mockBroadcastToOverlays).toHaveBeenCalledWith('dictation:pasted', 2)
    })

    it('waits while the person is in another window, and nothing is missing at the end', async () => {
      await begin()
      mockCaptureTargetWindow.mockReturnValue(ELSEWHERE)
      await piece('One.')
      await piece('Two.')
      await settled()
      expect(pastes()).toEqual([])
      vi.advanceTimersByTime(4000)
      await press()
      await finish('', 'said')
      expect(pastes()).toEqual(['One. Two.'])
    })

    it('pastes what waited as soon as there is more and the person is back', async () => {
      await begin()
      mockCaptureTargetWindow.mockReturnValue(ELSEWHERE)
      await piece('One.')
      await settled()
      mockCaptureTargetWindow.mockReturnValue(START)
      await piece('Two.')
      await settled()
      expect(pastes()).toEqual(['One. Two. '])
    })

    it('a window that takes no text is not asked again until the end', async () => {
      await begin()
      mockAutoPaste.mockResolvedValue(false)
      await piece('One.')
      await settled()
      await piece('Two.')
      await settled()
      expect(pastes()).toEqual(['One. '])
      vi.advanceTimersByTime(4000)
      await press()
      await finish('Three.')
      expect(pastes()).toEqual(['One. ', 'One. Two. Three.'])
    })

    it('Enter comes only at the end, and not when a part has no text', async () => {
      Object.assign(mockSettings, { dictateAlwaysSends: true })
      await begin()
      await piece('One.')
      await settled()
      expect(mockSendEnter).not.toHaveBeenCalled()
      vi.advanceTimersByTime(4000)
      await press()
      const done = finish('', 'said')
      await vi.advanceTimersByTimeAsync(200)
      await done
      expect(pastes()).toEqual(['One. '])
      expect(mockSendEnter).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(2000)
      await press()
      await piece('Again.')
      await settled()
      vi.advanceTimersByTime(4000)
      await press()
      const failed = finish('')
      await vi.advanceTimersByTimeAsync(200)
      await failed
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
    })

    it('a piece that comes after the end is not taken: its audio is still with the recording', async () => {
      await begin()
      let give = (_text: string): void => {}
      const late = mod.acceptPiece(session(), () => new Promise((r) => { give = r }))
      const refused = expect(late).rejects.toThrow('over')
      vi.advanceTimersByTime(4000)
      await press()
      await refused
      give('too late')
      await settled()
      expect(pastes()).toEqual([])
      await expect(piece('later')).rejects.toThrow('over')
    })

    it('after Escape what is pasted stays, and "Paste them" brings the last words', async () => {
      await begin()
      await piece('One.')
      await settled()
      vi.advanceTimersByTime(5000)
      on('dictation:cancel')(OWN_FRAME)
      expect(mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:undo-offer').at(-1)![1]).toBe('rest')
      on('dictation:undo-cancel')(OWN_FRAME)
      const id = mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:undo').at(-1)![1] as number
      expect(mod.saidLive(id)).toEqual({ text: 'One.', places: ['groq'] })
      await finish('Two.', undefined, id)
      expect(pastes()).toEqual(['One. ', 'Two.'])
    })

    it('tells what was said when no last request was needed', async () => {
      const told = vi.fn()
      mod.setAllSaidListener(told)
      await begin()
      await piece('One.')
      await settled()
      vi.advanceTimersByTime(4000)
      await press()
      await finish('', 'said')
      expect(told).toHaveBeenCalledWith('One.', ['groq'], expect.closeTo(4, 0))
    })

    it.each([
      ['it is off', () => { Object.assign(mockSettings, { livePaste: false }) }],
      ['a key is held while speaking', () => { mockSettings.hotkeyMode = 'hold'; mockWatchKeyRelease.mockReturnValue(() => {}) }],
      ['the system does not name windows', () => { mockCaptureTargetWindow.mockReturnValue(null) }]
    ])('everything is as before when %s', async (_, arrange) => {
      arrange()
      await begin()
      expect(activated()).toHaveLength(2)
      await expect(piece('One.')).rejects.toThrow('over')
    })
  })

  describe('a dictation without a copy in the history that gives no text', () => {
    const clip = (): { audio: { buffer: Buffer; filename: string }; wav: null; context: null; at: number; seconds: number; wentTo: string[] } =>
      ({ audio: { buffer: Buffer.from('speech'), filename: 'audio.webm' }, wav: null, context: null, at: 1, seconds: 0, wentTo: ['openai'] })
    const TARGET = { hwnd: 7, pid: 70 }
    const transcribe = vi.fn()
    const save = vi.fn()
    let press: () => Promise<void>
    const channel = (name: string): ((e: unknown, ...a: unknown[]) => unknown) =>
      (mockIpcOn.mock.calls.findLast((c) => c[0] === name) ?? mockIpcHandle.mock.calls.findLast((c) => c[0] === name))![1] as never
    const click = (action: string): unknown => channel('dictation:unsaved-action')(OWN_FRAME, action)
    const lastSession = (): number => mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:deactivate').at(-1)![1] as number
    const waiting = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:unsaved').at(-1)?.[1]

    /** What main/index.ts does around one failed attempt. */
    async function dictateInVain(audio = clip()): Promise<number> {
      await press()
      vi.advanceTimersByTime(4000)
      await press()
      const id = lastSession()
      expect(mod.holdUnsavedAudio(id, audio)).toBe(true)
      mod.audioFailed(id)
      await channel('dictation:result')(OWN_FRAME, '', id)
      return id
    }

    beforeEach(() => {
      vi.useFakeTimers()
      transcribe.mockReset()
      save.mockReset()
      mockCaptureTargetWindow.mockReturnValue(TARGET)
      mod.setUnsavedActions({ transcribe, save })
      mod.registerHotkey()
      press = mockRegister.mock.calls[0][1] as () => Promise<void>
    })
    afterEach(() => { mockCaptureTargetWindow.mockReset() })

    it('waits on the bar, which stays on the screen', async () => {
      await dictateInVain()
      expect(mod.getState()).toBe('idle')
      expect(waiting()).toBe(1)
      expect(mockShowOverlay.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mockHideOverlay.mock.invocationCallOrder.at(-1) ?? 0)
    })

    it('says why, in a few words', async () => {
      const why = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:waiting-why').at(-1)?.[1]
      await press()
      vi.advanceTimersByTime(4000)
      await press()
      mod.holdUnsavedAudio(lastSession(), clip())
      mod.audioFailed(lastSession(), 'OpenAI did not accept the key')
      expect(why()).toBe('OpenAI did not accept the key')
      await channel('dictation:result')(OWN_FRAME, '', lastSession())
      click('discard')
      expect(why()).toBe('')
    })

    it('"Try again" sends the same audio, and the text goes to the window it was meant for, without Enter', async () => {
      const audio = clip()
      await dictateInVain(audio)
      transcribe.mockResolvedValue('Hello')
      click('retry')
      expect(mod.getState()).toBe('transcribing')
      await vi.advanceTimersByTimeAsync(10)
      expect(transcribe.mock.calls[0][0].audio).toBe(audio.audio)
      expect(transcribe.mock.calls[0][0].seconds).toBe(4)
      expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.objectContaining({ target: TARGET, onlyInTarget: true }))
      expect(mockSendEnter).not.toHaveBeenCalled()
      expect(waiting()).toBe(0)
      await vi.advanceTimersByTimeAsync(2000)
      expect(mockHideOverlay.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mockShowOverlay.mock.invocationCallOrder.at(-1)!)
    })

    it('waits again when the second try fails, and when it is cancelled', async () => {
      await dictateInVain()
      transcribe.mockImplementation(async (c, id) => { mod.holdUnsavedAudio(id, c); mod.audioFailed(id); throw new Error('offline') })
      click('retry')
      await vi.advanceTimersByTimeAsync(10)
      expect(mod.getState()).toBe('idle')
      expect(waiting()).toBe(1)

      transcribe.mockImplementation((c, id) => { mod.holdUnsavedAudio(id, c); return new Promise(() => {}) })
      click('retry')
      await vi.advanceTimersByTimeAsync(10)
      expect(waiting()).toBe(0)
      channel('dictation:cancel')(OWN_FRAME)
      expect(mod.getState()).toBe('idle')
      expect(waiting()).toBe(1)
    })

    it('a first try that was cancelled is gone: that is what Cancel means here', async () => {
      await press()
      vi.advanceTimersByTime(4000)
      await press()
      const id = lastSession()
      mod.holdUnsavedAudio(id, clip())
      channel('dictation:cancel')(OWN_FRAME)
      mod.audioFailed(id)
      expect(waiting()).toBeUndefined()
      expect(mockHideOverlay).toHaveBeenCalled()
    })

    it('a provider that never answers does not take it along', async () => {
      await press()
      vi.advanceTimersByTime(4000)
      await press()
      mod.holdUnsavedAudio(lastSession(), clip())
      await vi.advanceTimersByTimeAsync(61_000)
      expect(mod.getState()).toBe('idle')
      expect(waiting()).toBe(1)
      expect(mockNotifyInfo).toHaveBeenCalledWith('Whisperio', expect.stringContaining('Try again or Save'))
    })

    it('gets a new bar when the page of the old one crashes', async () => {
      await dictateInVain()
      mockHideOverlay()
      mod.recorderGone()
      await vi.advanceTimersByTimeAsync(10)
      expect(waiting()).toBe(1)
      expect(mockShowOverlay.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mockHideOverlay.mock.invocationCallOrder.at(-1)!)
    })

    it('survives the next dictation, and two of them wait one after the other', async () => {
      await dictateInVain()
      vi.advanceTimersByTime(2000)
      await dictateInVain()
      expect(waiting()).toBe(2)
      mockDropDraft.mockReset()
      click('discard')
      expect(mockDropDraft).toHaveBeenCalledWith(lastSession() - 1)
      expect(waiting()).toBe(1)
    })

    it('"Save" hands it over once; when that fails it still waits', async () => {
      await dictateInVain()
      save.mockResolvedValue(false)
      click('save')
      await vi.advanceTimersByTimeAsync(10)
      expect(waiting()).toBe(1)
      expect(mockDropDraft).not.toHaveBeenCalled()
      save.mockResolvedValue(true)
      click('save')
      await vi.advanceTimersByTimeAsync(10)
      expect(waiting()).toBe(0)
      expect(mockDropDraft).toHaveBeenCalledWith(lastSession()) // the part that is still on a full disk
      click('save')
      expect(save).toHaveBeenCalledTimes(2)
    })

    describe('from the keyboard', () => {
      const KEY = 'Ctrl+Alt+Enter'
      const held = new Set<string>()
      const choose = (): void => (mockRegister.mock.calls.findLast((c) => c[0] === KEY)![1] as () => void)()
      const leave = (back: boolean): unknown => channel('dictation:leave-bar')(OWN_FRAME, back)
      const keyOnBar = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:bar-key').at(-1)?.[1]
      beforeEach(() => {
        held.clear()
        mockRegister.mockImplementation((key: string) => { held.add(key); return true })
        mockUnregister.mockImplementation((key: string) => { held.delete(key) })
        mockUnregisterAll.mockImplementation(() => held.clear())
        mockIsRegistered.mockImplementation((key: string) => held.has(key))
        mockFocusOverlay.mockReset()
        mockUnfocusOverlay.mockReset()
        mockGoBackTo.mockReset().mockReturnValue(true)
      })
      afterEach(() => {
        for (const m of [mockRegister, mockUnregister, mockUnregisterAll, mockIsRegistered]) m.mockReset()
      })

      it('the key belongs to other programs, except while something waits on the bar', async () => {
        expect(held.has(KEY)).toBe(false)
        await dictateInVain()
        expect([held.has(KEY), keyOnBar()]).toEqual([true, KEY])
        mod.reRegisterHotkeys() // the settings were saved
        expect([held.has(KEY), keyOnBar()]).toEqual([true, KEY])
        click('discard')
        expect([held.has(KEY), keyOnBar()]).toEqual([false, null])
      })

      it('takes another key when the first one is in use', async () => {
        mockRegister.mockImplementation((key: string) => { if (key === KEY) return false; held.add(key); return true })
        await dictateInVain()
        expect(keyOnBar()).toBe('Alt+Shift+Enter')
      })

      it('brings the keyboard to the bar, and back to the window where the person was', async () => {
        await dictateInVain()
        const NOW = { hwnd: 9, pid: 90 }
        mockCaptureTargetWindow.mockReturnValue(NOW)
        choose()
        expect(mockFocusOverlay).toHaveBeenCalledWith('dictation:choose')
        leave(true)
        expect(mockGoBackTo).toHaveBeenCalledWith(NOW)
        expect([waiting(), mockUnfocusOverlay.mock.calls.length]).toEqual([1, 0])
        leave(true)
        expect(mockGoBackTo).toHaveBeenCalledTimes(1)
      })

      it('lets go of the keyboard also where the system does not name windows', async () => {
        await dictateInVain()
        mockCaptureTargetWindow.mockReturnValue(null)
        choose()
        leave(true)
        expect(mockGoBackTo).not.toHaveBeenCalled()
        expect(mockUnfocusOverlay).toHaveBeenCalledTimes(1)
        expect(mockShowOverlay.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mockUnfocusOverlay.mock.invocationCallOrder.at(-1)!)
      })

      it('does not pull anybody back who has gone on to another window', async () => {
        await dictateInVain()
        choose()
        leave(false)
        expect([mockGoBackTo.mock.calls.length, mockUnfocusOverlay.mock.calls.length]).toEqual([0, 0])
      })

      it('"Try again" goes back first, and the text still goes only to the window it was meant for', async () => {
        await dictateInVain()
        const NOW = { hwnd: 9, pid: 90 }
        mockCaptureTargetWindow.mockReturnValue(NOW)
        transcribe.mockResolvedValue('Hello')
        choose()
        click('retry')
        leave(true)
        expect(mockGoBackTo).toHaveBeenCalledWith(NOW)
        await vi.advanceTimersByTimeAsync(10)
        expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.objectContaining({ target: TARGET, onlyInTarget: true }))
      })

      it('a new dictation starts in the window where the person was, not in the bar', async () => {
        await dictateInVain()
        choose()
        vi.advanceTimersByTime(2000)
        mockCaptureTargetWindow.mockClear()
        await press()
        expect(mockGoBackTo.mock.invocationCallOrder[0]).toBeLessThan(mockCaptureTargetWindow.mock.invocationCallOrder[0])
        expect(held.has(KEY)).toBe(false)
      })

      it('the half minute of a saved one does not run while the person chooses', async () => {
        await dictateInVain({ ...clip(), recordingId: 'rec-1' } as ReturnType<typeof clip>)
        choose()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(waiting()).toBe(1)
        leave(true)
        await vi.advanceTimersByTimeAsync(31_000)
        expect(waiting()).toBe(0)
      })
    })

    describe('that is in the history', () => {
      const saved = (): ReturnType<typeof clip> & { recordingId: string } => ({ ...clip(), recordingId: 'rec-1' })
      const inHistory = (): unknown => mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:waiting-saved').at(-1)?.[1]
      const barShown = (): boolean => mockShowOverlay.mock.invocationCallOrder.at(-1)! > (mockHideOverlay.mock.invocationCallOrder.at(-1) ?? 0)

      it('is offered too, for half a minute, and is never deleted or saved twice', async () => {
        await dictateInVain(saved())
        expect([waiting(), inHistory(), barShown()]).toEqual([1, true, true])
        mockDropDraft.mockReset()
        click('save')
        expect(save).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(29_000)
        expect(barShown()).toBe(true)
        await vi.advanceTimersByTimeAsync(2000)
        expect([waiting(), barShown()]).toEqual([0, false])

        vi.advanceTimersByTime(1000)
        await dictateInVain(saved())
        click('discard')
        expect(waiting()).toBe(0)
        expect(mockDropDraft).not.toHaveBeenCalled()
      })

      it('"Try again" works the same, but not for one that was deleted there or has its text', async () => {
        const outdated = vi.fn(() => false)
        mod.setUnsavedActions({ transcribe, save, outdated })
        await dictateInVain(saved())
        transcribe.mockResolvedValue('Hello')
        click('retry')
        await vi.advanceTimersByTimeAsync(2000)
        expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.objectContaining({ target: TARGET, onlyInTarget: true }))

        transcribe.mockClear()
        outdated.mockReturnValue(true)
        await dictateInVain(saved())
        click('retry')
        expect(transcribe).not.toHaveBeenCalled()
        expect(barShown()).toBe(false)
      })

      it('makes room for the next dictation; one that is not saved stays', async () => {
        await dictateInVain()
        vi.advanceTimersByTime(2000)
        await dictateInVain(saved())
        expect(waiting()).toBe(2)
        vi.advanceTimersByTime(2000)
        await press()
        expect([waiting(), inHistory()]).toEqual([1, false])
      })
    })

    it('a spoken command is not kept, and neither is the audio of an old session', async () => {
      mockSettings.commandHotkey = 'Ctrl+Alt+R'
      mod.reRegisterHotkeys()
      const command = mockRegister.mock.calls.findLast((c) => c[0] === 'Ctrl+Alt+R')![1] as () => Promise<void>
      await command()
      vi.advanceTimersByTime(4000)
      await command()
      expect(mod.getState()).toBe('transcribing')
      expect(mod.holdUnsavedAudio(lastSession(), clip())).toBe(false)
      expect(mod.holdUnsavedAudio(lastSession() - 1, clip())).toBe(false)
    })
  })

  describe('the hotkey while the text is still being made', () => {
    let press: () => Promise<void>
    let sessionId: number
    const result = (text: string): Promise<void> =>
      (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[] as [string, (e: unknown, t: string, id: number) => Promise<void>])[1](OWN_FRAME, text, sessionId)

    beforeEach(async () => {
      vi.useFakeTimers()
      mod.registerHotkey()
      press = mockRegister.mock.calls[0][1] as () => Promise<void>
      await press()
      vi.advanceTimersByTime(5000)
      await press()
      sessionId = mockSendToPrimaryOverlay.mock.calls.filter((c) => c[0] === 'dictation:deactivate').at(-1)![1] as number
    })

    it('one press asks and loses nothing: the text is pasted', async () => {
      vi.advanceTimersByTime(1000)
      await press()
      expect(notices()).toEqual(['Still transcribing. Press again to cancel.'])
      vi.advanceTimersByTime(3000)
      expect(mockBroadcastToOverlays).toHaveBeenCalledWith('dictation:overlay-info', { notice: null })
      await result('Hello')
      expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.anything())
    })

    it('a second press soon after cancels, and a late text is not pasted', async () => {
      const { withCancel } = await import('../src/main/stt/cancel')
      await pressTwice(press)
      await expect(withCancel(sessionId, async () => 'sent')).rejects.toThrow('was cancelled')
      expect(mod.getState()).toBe('idle')
      await result('too late')
      expect(mockAutoPaste).not.toHaveBeenCalled()
    })

    it('a second press more than three seconds later asks again', async () => {
      vi.advanceTimersByTime(1000)
      await press()
      vi.advanceTimersByTime(3200)
      await press()
      vi.advanceTimersByTime(250)
      expect(mod.getState()).toBe('transcribing')
      expect(notices()).toHaveLength(2)
    })

    it('a double tap by accident counts as one press', async () => {
      vi.advanceTimersByTime(100)
      await press() // the second half of the tap that ended the recording
      expect(notices()).toEqual([])
      vi.advanceTimersByTime(1000)
      await press()
      vi.advanceTimersByTime(300)
      await press()
      vi.advanceTimersByTime(250)
      expect(mod.getState()).toBe('transcribing')
      expect(notices()).toHaveLength(1)
    })

    it('a key that is held down counts as one press, also when it starts to repeat late', async () => {
      vi.advanceTimersByTime(1000)
      await press()
      vi.advanceTimersByTime(500) // the usual wait of the system before it repeats
      for (let i = 0; i < 60; i++) {
        await press()
        vi.advanceTimersByTime(33)
      }
      expect(mod.getState()).toBe('transcribing')
      expect(notices()).toHaveLength(1)
    })

    it('the key that cancelled, still held down, does not start a new recording', async () => {
      await pressTwice(press)
      vi.advanceTimersByTime(250)
      for (let i = 0; i < 60; i++) {
        await press()
        vi.advanceTimersByTime(33)
      }
      expect(mod.getState()).toBe('idle')
      vi.advanceTimersByTime(1000)
      await press()
      expect(mod.getState()).toBe('recording')
    })
  })

  beforeEach(async () => {
    vi.clearAllMocks()

    // Default mock behaviors
    mockRegister.mockReturnValue(true)
    mockIsRegistered.mockReturnValue(false)
    mockGetOverlayWindow.mockReturnValue(mockOverlayWin)
    mockEnsureOverlayReady.mockResolvedValue(mockOverlayWin)
    mockAutoPaste.mockResolvedValue(true)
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

  it.each([['nothing', 1], [undefined, 0]])('an empty result with reason %s shows %i message(s) and pastes nothing', async (reason, shown) => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>
    await activate()
    await activate()
    const handleResult = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (...a: unknown[]) => Promise<void>
    await handleResult(OWN_FRAME, '', undefined, reason)
    expect(mockNotifyInfo).toHaveBeenCalledTimes(shown)
    expect(mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:note').map((c) => c[1])).toEqual(shown ? ['No speech recognised'] : [])
    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mod.getState()).toBe('idle')
  })

  it('two presses while transcribing give up', async () => {
    mod.registerHotkey()
    const activate = mockRegister.mock.calls[0][1] as () => Promise<void>

    await activate() // -> recording
    await activate() // -> transcribing
    await pressTwice(activate) // -> idle

    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
  })

  it('one press while pasting starts the next recording as soon as the text is there', async () => {
    vi.useFakeTimers()
    mod.registerHotkey()
    const press = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result')![1] as (event: unknown, text: string) => Promise<void>
    await press()
    vi.advanceTimersByTime(3000)
    await press()
    let pasted!: (ok: boolean) => void
    mockAutoPaste.mockImplementation(() => new Promise((r) => (pasted = r)))
    const done = handleResult(OWN_FRAME, 'text')
    vi.advanceTimersByTime(1000)
    await press()
    expect(mod.getState()).toBe('pasting')
    expect(mockBroadcastToOverlays).not.toHaveBeenCalledWith('dictation:overlay-info', { notice: expect.stringContaining('Press again') })
    pasted(true)
    await done
    await vi.advanceTimersByTimeAsync(10)
    expect(mod.getState()).toBe('recording')
    await vi.advanceTimersByTimeAsync(500)
    expect(mod.getState()).toBe('recording')
  })

  it('the bar is away while the text is pasted, then says "Pasted" for a second and a half', async () => {
    vi.useFakeTimers()
    mod.registerHotkey()
    const press = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (event: unknown, text: string) => Promise<void>
    const barIsThere = (): boolean => mockShowOverlay.mock.invocationCallOrder.at(-1)! > (mockHideOverlay.mock.invocationCallOrder.at(-1) ?? 0)
    await press()
    await press()
    let duringPaste: boolean | null = null
    mockAutoPaste.mockImplementation(async () => { duringPaste = barIsThere(); return true })
    await handleResult(OWN_FRAME, 'two words')
    expect(duringPaste).toBe(false)
    expect(mockBroadcastToOverlays).toHaveBeenCalledWith('dictation:pasted', 2)
    await vi.advanceTimersByTimeAsync(1450)
    expect(barIsThere()).toBe(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(barIsThere()).toBe(false)
    expect(mockBroadcastToOverlays).toHaveBeenLastCalledWith('dictation:note', null)
  })

  it('two presses while pasting give up', async () => {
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

    const resultPromise = handleResult(OWN_FRAME, 'text')
    // setState('pasting') runs synchronously before await autoPaste
    expect(mod.getState()).toBe('pasting')

    await pressTwice(activate) // -> idle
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
    )[1] as (e: unknown) => void
    cancelFn(OWN_FRAME)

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

    await handleResult(OWN_FRAME, '')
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

    await handleResult(OWN_FRAME, 'Hello world')
    expect(mockAutoPaste).toHaveBeenCalledWith('Hello world', expect.anything())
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

    await handleResult(OWN_FRAME, 'Hello', sessionId)
    expect(mockAutoPaste).toHaveBeenCalledWith('Hello', expect.anything())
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

    await pressTwice(activate) // -> idle (user gives up; session invalidated)
    expect(mod.getState()).toBe('idle')

    // The abandoned transcription finally resolves carrying the OLD session id.
    await handleResult(OWN_FRAME, 'sensitive dictated text', staleSessionId)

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
    mockSettings.dictationHotkey = 'Ctrl+Throws'
    mockRegister.mockImplementationOnce(() => {
      throw new Error('invalid accelerator')
    })

    mod.registerHotkey()

    // custom threw, then candidate registered
    expect(mockRegister.mock.calls[0][0]).toBe('Ctrl+Throws')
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

    const resultPromise = handleResult(OWN_FRAME, 'send me')
    // flush the 100ms delay before Enter
    await vi.runAllTimersAsync()
    await resultPromise

    expect(mockAutoPaste).toHaveBeenCalledWith('send me', expect.anything())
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
    await handleResult(OWN_FRAME, 'plain text')

    expect(mockSendEnter).not.toHaveBeenCalled()
  })

  describe('"always press Enter"', () => {
    const TARGET = { hwnd: 7, pid: 8 }
    const result = (text: string): Promise<void> =>
      ((mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (e: unknown, t: string) => Promise<void>)(OWN_FRAME, text)
    const press = (n = 0): Promise<void> => (mockRegister.mock.calls[n][1] as () => Promise<void>)()
    const always = (on = true): void => { Object.assign(mockSettings, { dictateAlwaysSends: on }) }
    beforeEach(() => { mockCaptureTargetWindow.mockReturnValue(TARGET); mockSendEnter.mockReturnValue(true) })
    afterEach(() => { mockCaptureTargetWindow.mockReset(); mockSendEnter.mockReset() })

    it('presses it after an ordinary dictation, only in the window it started in', async () => {
      always()
      mod.registerHotkey()
      await press()
      await press()
      await result('hi')
      expect(mockAutoPaste).toHaveBeenCalledWith('hi', expect.objectContaining({ target: TARGET }))
      expect(mockSendEnter.mock.calls).toEqual([[{ onlyIn: TARGET }]])
    })

    it.each([
      ['the setting is off', () => always(false)],
      ['the window is not known', () => { always(); mockCaptureTargetWindow.mockReturnValue(null) }],
      ['nothing was pasted', () => { always(); mockAutoPaste.mockResolvedValue(false) }]
    ])('presses nothing when %s', async (_n, set) => {
      set()
      mod.registerHotkey()
      await press()
      await press()
      await result('hi')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('a link or a command line that starts or ends the dictation never presses Enter', async () => {
      always()
      mod.registerHotkey()
      await mod.cliToggle()
      await press()
      await result('started by a link')
      await press()
      await mod.cliStop()
      await result('ended by a link')
      expect(mockAutoPaste).toHaveBeenCalledTimes(2)
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('system audio and spoken commands are left alone', async () => {
      always()
      Object.assign(mockSettings, { outputRecordingHotkey: 'F7', commandHotkey: 'F8' })
      mockClipboardReadText.mockReturnValue('old')
      mockRewriteClipboardForCommand.mockResolvedValue({ ok: true, text: 'new' })
      mod.registerHotkey()
      for (const key of ['F7', 'F8']) {
        const n = mockRegister.mock.calls.findIndex((c) => c[0] === key)
        await press(n)
        await press(n)
        await result('words')
      }
      expect(mockAutoPaste).toHaveBeenCalledTimes(2)
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('says so when Enter was held back', async () => {
      always()
      mockSendEnter.mockReturnValue(false)
      mod.registerHotkey()
      await press()
      await press()
      await result('hi')
      expect(mockNotifyInfo).toHaveBeenCalledWith('Not sent', expect.stringContaining('Enter was not pressed'))
    })
  })

  it('the hotkey pressed twice at once does not change the window the text goes to', async () => {
    mockCaptureTargetWindow.mockReturnValueOnce({ hwnd: 1, pid: 1 }).mockReturnValueOnce({ hwnd: 2, pid: 2 })
    mod.registerHotkey()
    const press = mockRegister.mock.calls[0][1] as () => Promise<void>
    await Promise.all([press(), press()])
    await press()
    const h = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (e: unknown, t: string) => Promise<void>
    await h(OWN_FRAME, 'x')
    expect(mockAutoPaste).toHaveBeenCalledWith('x', expect.objectContaining({ target: { hwnd: 1, pid: 1 } }))
  })

  it('the bar names the microphone that is really open, and never stores or logs the name', async () => {
    const log = vi.spyOn(console, 'log')
    mod.registerHotkey()
    await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
    const live = mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:mic-live')![1] as (e: unknown, on: unknown, name?: unknown) => void
    const shown = (): string => (mockBroadcastToOverlays.mock.calls.filter((c) => c[0] === 'dictation:overlay-info').at(-1)![1] as { sourceName: string }).sourceName
    expect(shown()).toBe('Microphone')
    live(OWN_FRAME, true, { evil: 1 })
    expect(shown()).toBe('Microphone')
    live(OWN_FRAME, true, `Yeti Nano${'x'.repeat(500)}`)
    expect(shown()).toMatch(/^Yeti Nano/)
    expect(shown().length).toBeLessThanOrEqual(120)
    expect(JSON.stringify(log.mock.calls)).not.toContain('Yeti')
  })

  it('the bar offers Escape only when Escape works', async () => {
    mockRegister.mockImplementation((key: string) => key !== 'Escape')
    mod.registerHotkey()
    await (mockRegister.mock.calls[0][1] as () => Promise<void>)()
    expect(mockBroadcastToOverlays).toHaveBeenCalledWith('dictation:overlay-info', expect.objectContaining({ canCancel: false }))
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
      await pressTwice(mod.cliToggle)
      expect(mod.getState()).toBe('idle')
      await mod.cliToggle()
      await mod.cliToggle()
      await resultHandler()(OWN_FRAME, 'normal')
      expect(mockAutoPaste).toHaveBeenCalledWith('normal', expect.anything())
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
      await resultHandler()(OWN_FRAME, 'after watchdog')
      await vi.runAllTimersAsync()
      expect(mockAutoPaste).toHaveBeenCalledWith('after watchdog', expect.anything())
      expect(mockSendEnter).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('send -> cancel -> next dictation presses no Enter', async () => {
      mod.registerHotkey()
      await mod.cliSend()
      mod.cliCancel()
      await mod.cliToggle()
      await mod.cliToggle()
      await resultHandler()(OWN_FRAME, 'after cancel')
      expect(mockSendEnter).not.toHaveBeenCalled()
    })

    it('send normal flow still presses Enter exactly once', async () => {
      vi.useFakeTimers()
      mod.registerHotkey()
      await mod.cliSend()
      await mod.cliToggle()
      const p = resultHandler()(OWN_FRAME, 'go')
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
    await handleResult(OWN_FRAME, 'will fail')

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

    await pressTwice(activateOutput) // -> idle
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
    const cancelFn = escCall[1] as (e: unknown) => void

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

    it('ends the request too, so that no other provider gets the audio after that', async () => {
      const { withCancel } = await import('../src/main/stt/cancel')
      await toTranscribing()
      const sid = mockSendToPrimaryOverlay.mock.calls.find((c) => c[0] === 'dictation:deactivate')![1] as number
      await vi.advanceTimersByTimeAsync(60_000)
      await expect(withCancel(sid, async () => 'sent')).rejects.toThrow('This transcription was cancelled.')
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
      await handleResult(OWN_FRAME, 'late text', sid)
      expect(mockAutoPaste).not.toHaveBeenCalled()
      vi.useRealTimers()
    })
  })

  // --- pause / resume / re-register ---

  it('reports which hotkey really works when the wanted one is taken', () => {
    mockSettings = { dictationHotkey: 'Ctrl+Alt+D', dictateAndSendHotkey: 'Ctrl+Alt+S', outputRecordingHotkey: '', commandHotkey: '' }
    mockRegister.mockReturnValueOnce(false).mockReturnValueOnce(true).mockReturnValueOnce(false)
    const seen = vi.fn()
    mod.setHotkeyListener(seen)
    mod.registerHotkey()
    const status = seen.mock.calls.at(-1)![0]
    expect(status.dictation.wanted).toBe('Ctrl+Alt+D')
    expect(status.dictation.active).toMatch(/^(?!Ctrl\+Alt).+/)
    expect(status.send).toEqual({ wanted: 'Ctrl+Alt+S', active: null })
  })

  it('a single letter saved by an older version is not registered, and the user is told once', () => {
    vi.useFakeTimers()
    mockSettings = { dictationHotkey: 'A', dictateAndSendHotkey: 'Shift+B', outputRecordingHotkey: '', commandHotkey: 'F9' }
    mod.registerHotkey()
    mod.reRegisterHotkeys()
    const keys = mockRegister.mock.calls.map((c) => c[0])
    expect(keys).not.toContain('A')
    expect(keys).not.toContain('Shift+B')
    expect(keys).toContain('F9')
    expect(mod.getHotkeyStatus().dictation).toEqual({ wanted: 'A', active: 'Ctrl+Shift+Space' })
    // Not in the first moment, where the greeting of the tray icon would cover it.
    expect(mockNotifyError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10_000)
    expect(mockNotifyError).toHaveBeenCalledTimes(1)
    expect(mockNotifyError.mock.calls[0]).toEqual(['Hotkey switched off', expect.stringContaining('A and Shift+B'), 'hotkeys'])
  })

  describe('a media key as the dictation hotkey', () => {
    const press = (key: string): Promise<void> => (mockRegister.mock.calls.findLast((c) => c[0] === key)![1] as () => Promise<void>)()

    it('has one from the keyboard beside it, and that one ends the recording when the headset is silent', async () => {
      mockSettings = { dictationHotkey: 'MediaPlayPause', dictateAndSendHotkey: '', outputRecordingHotkey: '', commandHotkey: '' }
      mod.registerHotkey()
      expect(mod.getHotkeyStatus().dictation).toEqual({ wanted: 'MediaPlayPause', active: 'MediaPlayPause', backup: 'Ctrl+Shift+Space' })
      expect(mockNotifyError).not.toHaveBeenCalled()
      await press('MediaPlayPause')
      expect(mod.getState()).toBe('recording')
      const info = mockBroadcastToOverlays.mock.calls.findLast((c) => c[0] === 'dictation:overlay-info')![1]
      expect(info).toMatchObject({ stopHotkey: 'Ctrl+Shift+Space' }) // the one that surely works
      await press('Ctrl+Shift+Space')
      expect(mod.getState()).toBe('transcribing')
    })

    it('is a press to start and a press to stop also with "Hold to talk"', async () => {
      mockSettings = { dictationHotkey: 'MediaPlayPause', dictateAndSendHotkey: '', outputRecordingHotkey: '', commandHotkey: '', hotkeyMode: 'hold' } as never
      mod.registerHotkey()
      await press('MediaPlayPause')
      expect(mockBroadcastToOverlays.mock.calls.findLast((c) => c[0] === 'dictation:overlay-info')![1]).toMatchObject({ hold: false })
      expect(mod.getState()).toBe('recording')
    })

    it('is heard while a hotkey is being chosen, and not any more after that', () => {
      mockSettings = { dictationHotkey: 'F9', dictateAndSendHotkey: '', outputRecordingHotkey: '', commandHotkey: '' }
      mod.registerHotkey()
      mod.pauseHotkeys()
      const pressed = vi.fn()
      mod.listenForMediaKeys(pressed)
      void press('MediaPlayPause')
      expect(pressed).toHaveBeenCalledWith('MediaPlayPause')
      mockUnregisterAll.mockClear()
      mockRegister.mockClear()
      mod.resumeHotkeys()
      expect(mockUnregisterAll).toHaveBeenCalledTimes(1)
      expect(mockRegister.mock.calls.map((c) => c[0])).toEqual(['F9'])
    })

    it('works with the other hotkeys of an earlier build, also when one of them was never valid', () => {
      mockSettings = { dictationHotkey: 'MediaPlayPause', dictateAndSendHotkey: 'Ctrl+Shift+CapsLock', outputRecordingHotkey: 'Ctrl+Alt+Shift', commandHotkey: 'Ctrl+Shift+C' }
      mockRegister.mockImplementation((key: string) => {
        if (key === 'Ctrl+Alt+Shift') throw new TypeError('conversion failure')
        return true
      })
      mod.registerHotkey()
      expect(mod.getHotkeyStatus()).toMatchObject({
        dictation: { active: 'MediaPlayPause', backup: 'Ctrl+Shift+Space' }, send: { active: 'Ctrl+Shift+CapsLock' }, command: { active: 'Ctrl+Shift+C' }, output: { active: null }
      })
      expect(mockNotifyError).not.toHaveBeenCalled()
    })

    it('pausing and resuming takes both along, and another hotkey has none beside it', () => {
      mockSettings = { dictationHotkey: 'MediaPlayPause', dictateAndSendHotkey: '', outputRecordingHotkey: '', commandHotkey: '' }
      mod.registerHotkey()
      mockUnregister.mockClear()
      mod.pauseHotkeys()
      expect(mockUnregister.mock.calls.flat()).toEqual(expect.arrayContaining(['MediaPlayPause', 'Ctrl+Shift+Space']))
      mockRegister.mockClear()
      mod.resumeHotkeys()
      expect(mockRegister.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['MediaPlayPause', 'Ctrl+Shift+Space']))
      mockSettings = { ...mockSettings, dictationHotkey: 'F9' }
      mod.reRegisterHotkeys()
      expect(mod.getHotkeyStatus().dictation).toEqual({ wanted: 'F9', active: 'F9' })
    })
  })

  it('pauseHotkeys unregisters all active hotkeys', () => {
    mockSettings.dictationHotkey = 'F6'
    mockSettings.dictateAndSendHotkey = 'F7'
    mockSettings.outputRecordingHotkey = 'F8'
    mod.registerHotkey()
    mockUnregister.mockClear()

    mod.pauseHotkeys()

    expect(mockUnregister).toHaveBeenCalledWith('F6')
    expect(mockUnregister).toHaveBeenCalledWith('F7')
    expect(mockUnregister).toHaveBeenCalledWith('F8')
  })

  it('resumeHotkeys re-registers all active hotkeys', () => {
    mockSettings.dictationHotkey = 'F6'
    mockSettings.dictateAndSendHotkey = 'F7'
    mockSettings.outputRecordingHotkey = 'F8'
    mod.registerHotkey()
    mockRegister.mockClear()

    mod.resumeHotkeys()

    expect(mockRegister).toHaveBeenCalledWith('F6', expect.any(Function))
    expect(mockRegister).toHaveBeenCalledWith('F7', expect.any(Function))
    expect(mockRegister).toHaveBeenCalledWith('F8', expect.any(Function))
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
    mockSettings.dictateAndSendHotkey = 'F7'
    mockSettings.outputRecordingHotkey = 'F8'
    mod.registerHotkey()
    mod.unregisterHotkey()

    expect(mockUnregister).toHaveBeenCalledWith('F7')
    expect(mockUnregister).toHaveBeenCalledWith('F8')
    expect(mod.getActiveSendHotkey()).toBeNull()
  })

  // --- COMMAND mode (v1.7) ---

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

  it('force-resets a stuck command session when the plain dictation hotkey is pressed', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mod.registerHotkey()
    const cmdCall = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[]
    const activateCommand = cmdCall[1] as () => Promise<void>
    const activate = mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+Space') as unknown[]
    const activateFn = activate[1] as () => Promise<void>

    await activateCommand() // -> command
    expect(mod.getState()).toBe('command')

    await activateFn() // plain dictation hotkey force-resets the stuck command session
    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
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

    await handleResult(OWN_FRAME, 'make this more formal')

    expect(mockRewriteClipboardForCommand).toHaveBeenCalledWith(
      'Dear team, we ship tomorrow.',
      'make this more formal',
      expect.any(AbortSignal)
    )
    // The REWRITTEN text is pasted — never the spoken instruction itself.
    expect(mockAutoPaste).toHaveBeenCalledWith('Dear team, we will ship tomorrow.', expect.anything())
    expect(mockAutoPaste).not.toHaveBeenCalledWith('make this more formal', expect.anything())
    expect(mod.getState()).toBe('idle')
  })

  it('shows that the AI is working, and Escape ends it without touching anything', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('Dear team, we ship tomorrow.')
    let signal: AbortSignal | undefined
    mockRewriteClipboardForCommand.mockImplementation((_t: string, _c: string, cancel: AbortSignal) => {
      signal = cancel
      return new Promise((r) => cancel.addEventListener('abort', () => r({ text: 'Dear team, we ship tomorrow.', ok: false, stopped: 'cancelled' })))
    })
    mod.registerHotkey()
    const activateCommand = (mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[])[1] as () => Promise<void>
    const handleResult = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (event: unknown, text: string) => Promise<void>
    await activateCommand()
    await activateCommand()
    mockHideOverlay.mockClear()
    const pending = handleResult(OWN_FRAME, 'make this more formal')
    expect(mockHideOverlay).not.toHaveBeenCalled()
    expect(mockBroadcastToOverlays).toHaveBeenLastCalledWith('dictation:overlay-info', expect.objectContaining({ rewriting: true }))

    const escape = (mockRegister.mock.calls.findLast((c) => c[0] === 'Escape') as unknown[])[1] as () => void
    escape()
    await pending
    expect(signal?.aborted).toBe(true)
    expect(mod.getState()).toBe('idle')
    expect(mockHideOverlay).toHaveBeenCalled()
    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mockHandleCommandError).not.toHaveBeenCalled()
  })

  it('a command whose transcription takes too long gives Escape back', async () => {
    vi.useFakeTimers()
    try {
      mockSettings.commandHotkey = 'Ctrl+Shift+C'
      mod.registerHotkey()
      const command = (mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[])[1] as () => Promise<void>
      await command()
      await command()
      mockIsRegistered.mockReturnValue(true)
      mockUnregister.mockClear()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mod.getState()).toBe('idle')
      expect(mockUnregister).toHaveBeenCalledWith('Escape')
    } finally {
      vi.useRealTimers()
    }
  })

  it('registering again leaves no listener behind', () => {
    const on = vi.mocked(mockIpcOn)
    mod.registerHotkey()
    const added = on.mock.calls.map((c) => c[0])
    mod.unregisterHotkey()
    expect(vi.mocked(mockIpcRemoveListener).mock.calls.map((c) => c[0]).sort()).toEqual(added.sort())
  })

  it('Escape also ends a command that is still being transcribed, but not a dictation', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    const held = new Set<string>()
    mockRegister.mockImplementation((...args: unknown[]) => { held.add(args[0] as string); return true })
    mockIsRegistered.mockImplementation((...args: unknown[]) => held.has(args[0] as string))
    mockUnregister.mockImplementation((...args: unknown[]) => { held.delete(args[0] as string) })
    mod.registerHotkey()
    const run = (key: string): (() => Promise<void>) => (mockRegister.mock.calls.findLast((c) => c[0] === key) as unknown[])[1] as () => Promise<void>

    await run('Ctrl+Shift+C')()
    await run('Ctrl+Shift+C')()
    expect(mod.getState()).toBe('transcribing')
    expect(held.has('Escape')).toBe(true)
    mod.reRegisterHotkeys() // a setting was saved in the meantime
    expect(held.has('Escape')).toBe(true)
    run('Escape')()
    expect(mod.getState()).toBe('idle')
    expect(held.has('Escape')).toBe(false)
  })

  it('drops a command rewrite that finishes after the user reset the session, and leaves the new session alone', async () => {
    mockSettings.commandHotkey = 'Ctrl+Shift+C'
    mockClipboardReadText.mockReturnValue('Dear team, we ship tomorrow.')
    let finishRewrite: (r: { text: string; ok: boolean }) => void = () => {}
    mockRewriteClipboardForCommand.mockReturnValue(new Promise((r) => { finishRewrite = r }))
    mod.registerHotkey()
    const activateCommand = (mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+C') as unknown[])[1] as () => Promise<void>
    const activateFn = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (
      mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
    )[1] as (event: unknown, text: string) => Promise<void>

    await activateCommand() // -> command
    await activateCommand() // -> transcribing
    const pending = handleResult(OWN_FRAME, 'make this more formal') // -> pasting, waiting for the model
    await pressTwice(activateFn) // the user gives up
    vi.advanceTimersByTime(1000)
    await activateFn() // ...and starts a new dictation in another window
    expect(mod.getState()).toBe('recording')

    finishRewrite({ text: 'late rewrite', ok: true })
    await pending

    expect(mockAutoPaste).not.toHaveBeenCalled()
    expect(mod.getState()).toBe('recording')
  })

  it('does not press Enter when dictate-and-send was reset while pasting', async () => {
    vi.useFakeTimers()
    try {
      mockSettings.dictateAndSendHotkey = 'Ctrl+Shift+E'
      mod.registerHotkey()
      const activateFn = mockRegister.mock.calls[0][1] as () => Promise<void>
      const activateSend = (mockRegister.mock.calls.find((c) => c[0] === 'Ctrl+Shift+E') as unknown[])[1] as () => Promise<void>
      const handleResult = (
        mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[]
      )[1] as (event: unknown, text: string) => Promise<void>
      await activateSend()
      await activateSend()
      const pending = handleResult(OWN_FRAME, 'send me')
      mod.cliCancel()
      await vi.advanceTimersByTimeAsync(500)
      await pending
      expect(mockSendEnter).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores results and cancels sent from a frame that is not ours', async () => {
    mod.registerHotkey()
    const activateFn = mockRegister.mock.calls[0][1] as () => Promise<void>
    const handleResult = (mockIpcHandle.mock.calls.find((c) => c[0] === 'dictation:result') as unknown[])[1] as (
      event: unknown,
      text: string
    ) => unknown
    const cancelFn = (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[])[1] as (e: unknown) => void
    const foreign = { senderFrame: { url: 'file:///home/me/Downloads/evil.html' } }

    await activateFn()
    cancelFn(foreign)
    expect(mod.getState()).toBe('recording')
    await activateFn()
    expect(() => handleResult(foreign, 'rm -rf ~')).toThrow(/untrusted/)
    expect(mockAutoPaste).not.toHaveBeenCalled()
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
    await handleResult(OWN_FRAME, 'make this more formal')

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
    await handleResult(OWN_FRAME, 'make this more formal')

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
    await handleResult(OWN_FRAME, 'make this more formal')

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
    await handleResult(OWN_FRAME, 'hello world')

    expect(mockRewriteClipboardForCommand).not.toHaveBeenCalled()
    expect(mockAutoPaste).toHaveBeenCalledWith('hello world', expect.anything())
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
    beforeEach(() => mod.registerHotkey()) // as at start; it also listens to the bar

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
      await handleResult(OWN_FRAME, 'hello')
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
      const p = h(OWN_FRAME, 'hello')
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
      await pressTwice(mod.cliToggle)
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
      await h(OWN_FRAME, 'one')
      expect(mockSendEnter).toHaveBeenCalledTimes(1)
      mockSendEnter.mockClear()
      await mod.cliToggle()
      await mod.cliToggle()
      await h(OWN_FRAME, 'two')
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
      await activate() // a deliberate later press asks first
      expect(mod.getState()).toBe('transcribing')
      expect(notices()).toEqual(['Still transcribing. Press again to cancel.'])
    })

    it('cancels the watcher on cancel()', async () => {
      const activate = await setup()
      await activate()
      const cancelFn = (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[])[1] as (e: unknown) => void
      cancelFn(OWN_FRAME)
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
      const cancelFn = (mockIpcOn.mock.calls.find((c) => c[0] === 'dictation:cancel') as unknown[])[1] as (e: unknown) => void
      cancelFn(OWN_FRAME)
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

    it('two presses long after a hold release cancel and do not restart the watcher', async () => {
      const activate = await setup()
      await activate()
      vi.advanceTimersByTime(600)
      release()
      vi.advanceTimersByTime(5000)
      mockWatchKeyRelease.mockClear()
      await pressTwice(activate)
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
      mod.registerHotkey()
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
