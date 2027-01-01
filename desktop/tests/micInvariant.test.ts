// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createElement } from 'react'
import { render, cleanup, act } from '@testing-library/react'
import { readFileSync, readdirSync } from 'fs'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'

/**
 * The rule this file guards: whenever an audio stream is open, the recording bar is on screen,
 * shows that it is recording and offers Stop. And there is never more than one stream.
 *
 * The real main-process state machine (hotkeyManager) and the real overlay (DictationOverlay +
 * useDictation) run together here over an in-memory IPC bus; only Electron and the microphone are fakes.
 */

type Fn = (...args: unknown[]) => unknown
const bus = vi.hoisted(() => ({
  shortcuts: new Map<string, () => unknown>(),
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  listeners: new Map<string, (...a: unknown[]) => unknown>(),
  renderer: new Map<string, Set<(...a: unknown[]) => unknown>>(),
  visible: false,
  /** Channels whose next message gets lost, as when the page is not listening yet. */
  lose: new Set<string>(),
  notified: [] as string[],
  replaced: 0,
  /** The recording sign in the tray. */
  tray: false,
  cues: [] as string[],
  sounds: true
}))
const toBar = (channel: string, ...args: unknown[]): void => { for (const fn of bus.renderer.get(channel) ?? []) fn(...args) }
const OWN = { sender: { send: toBar }, senderFrame: { url: pathToFileURL(resolve(__dirname, '../src/renderer/dictation/overlay.html')).href } }

vi.mock('electron', () => ({
  app: { getPath: () => '/mock/userData' },
  globalShortcut: {
    register: (k: string, fn: () => unknown) => { bus.shortcuts.set(k, fn); return true },
    unregister: (k: string) => bus.shortcuts.delete(k),
    unregisterAll: () => bus.shortcuts.clear(),
    isRegistered: (k: string) => bus.shortcuts.has(k)
  },
  ipcMain: {
    on: (c: string, fn: Fn) => bus.listeners.set(c, fn),
    handle: (c: string, fn: Fn) => bus.handlers.set(c, fn),
    removeListener: (c: string) => bus.listeners.delete(c),
    removeHandler: (c: string) => bus.handlers.delete(c)
  },
  clipboard: { readText: () => 'clipboard text' },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../src/main/dictation/overlayWindow', () => {
  const send = (channel: string, ...args: unknown[]): void => { if (bus.lose.delete(channel)) return; for (const fn of bus.renderer.get(channel) ?? []) fn(...args) }
  return {
    showOverlay: () => { bus.visible = true },
    hideOverlay: () => { bus.visible = false },
    ensureOverlayReady: async () => ({}),
    isRecorder: () => true,
    replaceRecorder: () => { bus.replaced++ },
    broadcastToOverlays: send,
    sendToPrimaryOverlay: send
  }
})
const paste = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../src/main/dictation/autoPaste', () => ({
  autoPaste: paste, captureTargetWindow: vi.fn(), restoreTargetWindow: vi.fn(), sendEnter: vi.fn()
}))
vi.mock('../src/main/settingsManager', () => ({
  loadSettings: () => ({ dictationHotkey: 'F1', dictateAndSendHotkey: 'F2', outputRecordingHotkey: 'F3', commandHotkey: 'F4', saveRecordings: true, recordingSounds: bus.sounds })
}))
const drafts = vi.hoisted(() => ({ notePaused: vi.fn(), startDraft: vi.fn(), dropDraft: vi.fn(), releaseDraft: vi.fn(), recoverDraft: vi.fn(async () => true) }))
vi.mock('../src/main/recordingDrafts', () => drafts)
vi.mock('../src/main/transcribe', () => ({ canTranscribe: () => true, rewriteClipboardForCommand: async () => ({ ok: true, text: 'rewritten' }) }))
vi.mock('../src/main/errorHandler', () => ({ notifyError: vi.fn(), notifyInfo: (title: string) => { bus.notified.push(title) }, handleCommandError: vi.fn() }))
vi.mock('../src/main/dictation/keyHold', () => ({ watchKeyRelease: () => null, setKeyHoldNotifier: vi.fn() }))

// --- the microphone ---
let open = 0
let maxOpen = 0
/** Asked for the microphone before the tray showed it. Checked after every test. */
let openedWithoutSign = 0
let micDelay = 0
let tracks: { enabled: boolean; stop: () => void; end: () => void }[] = []
const named = vi.fn(() => 'Default - Yeti Nano')
const mic = async (): Promise<unknown> => {
  if (!bus.tray || !bus.visible) openedWithoutSign++
  if (micDelay) await new Promise((r) => setTimeout(r, micDelay))
  let live = true
  let onended: (() => void) | null = null
  open++
  maxOpen = Math.max(maxOpen, open)
  const kill = (): void => { if (live) { live = false; open-- } }
  const track = {
    enabled: true,
    get label() { return named() },
    getSettings: () => ({ deviceId: 'default' }),
    stop: kill,
    end: () => { kill(); onended?.() },
    addEventListener: (_: string, fn: () => void) => { onended = fn }
  }
  tracks.push(track)
  return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }
}
class FakeRecorder {
  static isTypeSupported = (): boolean => true
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start(): void { this.state = 'recording'; this.ondataavailable?.({ data: new Blob([new Uint8Array(2000)]) }) }
  stop(): void { this.state = 'inactive'; this.onstop?.() }
  requestData(): void { recorderLog.push('data') }
  pause(): void { this.state = 'paused'; recorderLog.push('pause') }
  resume(): void { this.state = 'recording'; recorderLog.push(`resume ${tracks.at(-1)!.enabled}`) }
}
let recorderLog: string[] = []

const conversationSave = vi.fn(async () => ({ saved: true, partKept: false }))
const recordingsSave = vi.fn(async () => ({ id: 'r1' }))
let view: ReturnType<typeof render>

/** Frames, as the system hands them out: none while another program covers the window. */
let covered = false
let waiting = new Map<number, FrameRequestCallback>()
const cover = (): void => { covered = true; Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }
const uncover = (): void => {
  covered = false
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  const due = [...waiting.values()]
  waiting = new Map()
  for (const cb of due) requestAnimationFrame(cb)
}
vi.mock('../src/renderer/audio/cue', () => ({ playCue: vi.fn() }))

const flush = async (ms = 0): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
/** The rule itself, checked after every event. */
function check(after: string): void {
  expect(open, `${after}: open streams`).toBeLessThanOrEqual(1)
  if (open === 1) {
    expect(bus.visible, `${after}: bar on screen`).toBe(true)
    expect(bus.tray, `${after}: sign in the tray`).toBe(true)
    expect(view.container.querySelector('[data-testid="overlay-stop"]'), `${after}: Stop button`).not.toBeNull()
  }
}
const press = (key: string) => async (): Promise<void> => { await act(async () => { await bus.shortcuts.get(key)?.() }) }

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const m of [bus.shortcuts, bus.handlers, bus.listeners, bus.renderer]) m.clear()
  bus.visible = false
  bus.lose.clear()
  bus.notified = []
  bus.replaced = 0
  bus.tray = false
  bus.cues = []
  bus.sounds = true
  open = maxOpen = micDelay = openedWithoutSign = 0
  tracks = []
  conversationSave.mockClear()
  recordingsSave.mockClear()
  paste.mockClear()
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  // Windows and macOS stop the frames of a covered window. Linux has its own test.
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  waiting = new Map()
  uncover()
  const [frame, cancelFrame] = [window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window)]
  let id = -1
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { if (!covered) return frame(cb); waiting.set(--id, cb); return id })
  vi.stubGlobal('cancelAnimationFrame', (n: number) => { if (!waiting.delete(n)) cancelFrame(n) })
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: mic, getDisplayMedia: mic }, configurable: true })
  const on = (channel: string) => (fn: Fn) => {
    if (!bus.renderer.has(channel)) bus.renderer.set(channel, new Set())
    bus.renderer.get(channel)!.add(fn)
    return () => bus.renderer.get(channel)!.delete(fn)
  }
  const invoke = (channel: string) => async (...a: unknown[]) => bus.handlers.get(channel)?.(OWN, ...a)
  const send = (channel: string) => (...a: unknown[]) => { bus.listeners.get(channel)?.(OWN, ...a) }
  // @ts-expect-error in-memory stand-in for the preload bridge
  window.api = {
    dictation: {
      onActivate: on('dictation:activate'), onActivateOutput: on('dictation:activate-output'),
      onActivateConversation: on('dictation:activate-conversation'), onDeactivate: on('dictation:deactivate'),
      onSetAside: on('dictation:set-aside'), onUndo: on('dictation:undo'), onForget: on('dictation:forget'), onUndoOffer: on('dictation:undo-offer'), requestUndo: send('dictation:undo-cancel'),
      onPause: on('dictation:pause'), onCancel: on('dictation:cancel'), onStateChanged: on('dictation:state-changed'),
      onOverlayInfo: on('dictation:overlay-info'), onMicLive: on('dictation:mic-live'), onPasted: on('dictation:pasted'),
      sendResult: invoke('dictation:result'), requestStop: send('dictation:stop'), reportMicLive: send('dictation:mic-live'),
      reportReady: send('dictation:overlay-ready'), reportBarReady: send('dictation:bar-ready'), reportBarShown: send('dictation:bar-shown'),
      reportBarVisible: send('dictation:bar-visible'), onCue: on('dictation:cue'), onLevel: on('dictation:level'), reportLevel: send('dictation:level'),
      appendDraft: vi.fn(async () => {}), reportError: vi.fn(async () => {}), transcribe: async () => 'two words'
    },
    settings: { load: async () => ({ saveRecordings: true, sttProvider: 'openai', providerChain: ['openai'], inputDeviceId: '' }) },
    recordings: { save: recordingsSave, update: async () => null },
    conversation: { save: conversationSave, pause: async (paused: boolean) => pauseConversation(paused) }
  }
  vi.resetModules()
  const main = await import('../src/main/dictation/hotkeyManager')
  main.setMicSignListener((on: boolean) => { bus.tray = on })
  main.registerHotkey()
  bus.renderer.set('dictation:cue', new Set([(kind) => { bus.cues.push(kind as string) }]))
  const { DictationOverlay } = await import('../src/renderer/components/dictation/DictationOverlay')
  mountBar = () => { view = render(createElement(DictationOverlay)) }
  mountBar()
  startConversation = main.startConversation
  pauseConversation = main.pauseConversation
  conversationState = main.getConversationState
  reRegister = main.reRegisterHotkeys
  recorderGone = main.recorderGone
})
let mountBar: () => void
let startConversation: () => Promise<boolean>
let pauseConversation: (on: boolean) => void
let conversationState: () => { active: boolean; startedAt: number | null; pausedAt?: number }
let reRegister: () => void
let recorderGone: () => void
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  expect(openedWithoutSign).toBe(0)
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // @ts-expect-error test cleanup
  delete window.api
})

const EVENTS: Record<string, () => Promise<void>> = {
  dictate: press('F1'),
  send: press('F2'),
  output: press('F3'),
  command: press('F4'),
  escape: press('Escape'),
  conversation: async () => { await act(async () => { await startConversation() }) },
  doubleConversation: async () => { await act(async () => { await Promise.all([startConversation(), startConversation()]) }) },
  doubleDictate: async () => { await act(async () => { await Promise.all([bus.shortcuts.get('F1')!(), bus.shortcuts.get('F1')!()]) }) },
  stop: async () => { await act(async () => { view.container.querySelector<HTMLElement>('[data-testid="overlay-stop"]')?.click() }) },
  unplug: async () => { await act(async () => { tracks.at(-1)?.end() }) },
  wait: async () => flush(300)
}

describe('an open microphone is always visible and can be stopped', () => {
  it.each([
    ['command hotkey during dictation', ['dictate', 'wait', 'command', 'wait']],
    ['dictation hotkey during a command', ['command', 'wait', 'dictate', 'wait']],
    ['system audio hotkey during a command', ['command', 'wait', 'output', 'wait']],
    ['two presses at once', ['doubleDictate', 'wait']],
    ['double click on New Conversation', ['doubleConversation', 'wait']],
    ['command hotkey during a conversation', ['conversation', 'wait', 'command', 'wait']]
  ])('%s', async (_name, steps) => {
    for (const step of steps) {
      await EVENTS[step]()
      check(step)
      await flush(1)
      check(`${step} + 1 ms`)
    }
    expect(maxOpen).toBe(1)
  })

  it('holds for 24 random sequences of 20 events, with a slow and a fast microphone', async () => {
    let seed = 7
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    const names = Object.keys(EVENTS)
    for (let run = 0; run < 24; run++) {
      micDelay = run % 2 ? 120 : 0
      const trail: string[] = []
      for (let i = 0; i < 20; i++) {
        const name = names[next(names.length)]
        trail.push(name)
        await EVENTS[name]()
        check(`run ${run}: ${trail.join(' > ')}`)
        await flush(next(3) * 60)
        check(`run ${run}: ${trail.join(' > ')} (later)`)
      }
    }
    expect(maxOpen).toBe(1)
  }, 60_000)
})

describe('no microphone before the bar is on screen', () => {
  const START = ['dictate', 'send', 'output', 'command', 'conversation']

  it.each(START)('%s: a bar page that is still loading gets the state later, and only then the microphone opens', async (step) => {
    cleanup()
    await EVENTS[step]()
    await flush(300)
    expect(tracks).toHaveLength(0)
    await act(async () => mountBar())
    check('page loaded')
    await flush(200)
    expect(open).toBe(1)
    check('bar shown')
  })

  it.each(START)('%s: a bar that never shows up means no recording, and the user is told', async (step) => {
    bus.lose.add('dictation:state-changed')
    await EVENTS[step]()
    await flush(300)
    expect(tracks).toHaveLength(0)
    await flush(1000)
    expect(tracks).toHaveLength(0)
    expect(bus.visible).toBe(false)
    expect(bus.notified).toEqual(['Recording did not start'])
    // The next attempt is a new one.
    await EVENTS[step]()
    await flush(300)
    expect(open).toBe(1)
    check('second attempt')
  })

  it('a page that does not answer twice in a row is replaced', async () => {
    cleanup()
    for (let i = 0; i < 2; i++) { await EVENTS.dictate(); await flush(1100) }
    expect(bus.replaced).toBe(1)
  })

  it.each([['dictate', 'dictate'], ['command', 'command'], ['conversation', 'dictate'], ['dictate', 'escape']])('%s, then %s before the bar is there: nothing is recorded and nothing hangs', async (first, second) => {
    cleanup()
    await EVENTS[first]()
    await EVENTS[second]()
    await act(async () => mountBar())
    await flush(1200)
    expect(tracks).toHaveLength(0)
    expect(bus.visible).toBe(false)
    expect(bus.notified).toEqual([])
    await EVENTS.dictate()
    await flush(300)
    expect(open).toBe(1)
  })
})

describe('the bar', () => {
  it('names the microphone only once it is open, and the keys from the start', async () => {
    named.mockClear()
    micDelay = 200
    const text = (id: string): string | undefined => view.container.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\u00a0/g, ' ')
    await EVENTS.dictate()
    await flush(100)
    expect(named).not.toHaveBeenCalled()
    expect(text('overlay-hint')).toBe('F1 to finish · Esc to cancel')
    await flush(400)
    expect(text('overlay-source')).toBe('Yeti Nano')
    expect(tracks).toHaveLength(1)
    await EVENTS.escape()
    await EVENTS.send()
    await flush(400)
    expect(text('overlay-hint')).toBe('F1 to finish, then Enter · Esc to cancel')
    await EVENTS.escape()
    await EVENTS.output()
    await flush(400)
    expect(text('overlay-source')).toBe('System audio')
  })
})

describe('a full-screen program covers the bar', () => {
  const START = ['dictate', 'send', 'output', 'command', 'conversation']

  it.each(START)('%s: the microphone opens after a short wait, with a sound and the sign in the tray', async (step) => {
    cover()
    await EVENTS[step]()
    await flush(250)
    expect(tracks).toHaveLength(0)
    await flush(100)
    expect(open).toBe(1)
    check('covered')
    expect(bus.cues).toEqual(['start'])
    await EVENTS[step === 'conversation' ? 'stop' : step]()
    await flush(300)
    expect(open).toBe(0)
    expect(bus.tray).toBe(false)
    expect(bus.cues).toEqual(['start', 'end'])
  })

  it('without the page itself the microphone stays closed, however long it takes', async () => {
    cleanup()
    cover()
    await EVENTS.dictate()
    await flush(5000)
    expect(tracks).toHaveLength(0)
    expect(bus.tray).toBe(false)
    expect(bus.cues).toEqual([])
    expect(bus.notified).toEqual(['Recording did not start'])
  })

  it('the bar comes back during the recording: the same recording goes on', async () => {
    cover()
    await EVENTS.dictate()
    await flush(400)
    uncover()
    await flush(400)
    expect(tracks).toHaveLength(1)
    expect(open).toBe(1)
    check('back')
    await EVENTS.dictate()
    await flush(300)
    expect(bus.cues).toEqual(['start', 'end'])
    expect(recordingsSave).toHaveBeenCalledTimes(1)
  })

  it('the bar comes back during the wait: the usual way, without a sound', async () => {
    cover()
    await EVENTS.dictate()
    await flush(100)
    uncover()
    await flush(100)
    expect(open).toBe(1)
    await flush(1000)
    expect(tracks).toHaveLength(1)
    expect(bus.cues).toEqual([])
  })

  it('Linux: every recording has its sounds, because frames do not prove that the bar is seen', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    await EVENTS.dictate()
    await flush(300)
    expect(bus.cues).toEqual(['start'])
    await flush(800) // a second press that is sooner counts as the same key held down
    cover()
    expect(bus.cues).toEqual(['start'])
    await EVENTS.dictate()
    await flush(300)
    expect(bus.cues).toEqual(['start', 'end'])
  })

  it('the bar is covered during the recording: a sound says at once that it goes on, and later that it ended', async () => {
    await EVENTS.dictate()
    await flush(300)
    cover()
    check('covered in the middle')
    expect(bus.cues).toEqual(['start'])
    uncover()
    cover()
    await EVENTS.dictate()
    await flush(300)
    expect(bus.cues).toEqual(['start', 'end'])
  })

  it('the bars follow the microphone while it is open, and nothing else', async () => {
    const heights = (): string[] => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="overlay-level"] > *')).map((b) => b.style.transform)
    await EVENTS.dictate()
    await flush(300)
    const flat = heights()
    expect(new Set(flat)).toEqual(new Set(['scaleY(0.15)']))
    window.api.dictation.reportLevel(1)
    expect(heights()[2]).toBe('scaleY(1.00)')
    for (const odd of [-1, 2, NaN, '1', undefined]) window.api.dictation.reportLevel(odd as number)
    expect(heights()[2]).toBe('scaleY(1.00)')
    window.api.dictation.reportLevel(0)
    expect(heights()).toEqual(flat)
    await EVENTS.dictate()
    await flush(300)
    const late = vi.fn()
    const off = window.api.dictation.onLevel(late)
    window.api.dictation.reportLevel(1)
    off()
    expect(late).not.toHaveBeenCalled()
  })

  it('no sound in the usual way, or when the user switched it off', async () => {
    await EVENTS.dictate()
    await flush(300)
    check('usual')
    await EVENTS.dictate()
    await flush(3000)
    expect(bus.cues).toEqual([])
    bus.sounds = false
    cover()
    await EVENTS.dictate()
    await flush(400)
    expect(open).toBe(1)
    check('covered, sounds off')
    await EVENTS.escape()
    await flush(1)
    expect(bus.cues).toEqual([])
    expect(bus.tray).toBe(false)
  })

  it('the sign in the tray goes away when the recording window dies', async () => {
    await EVENTS.dictate()
    await flush(300)
    expect(bus.tray).toBe(true)
    recorderGone()
    expect(bus.tray).toBe(false)
  })
})

describe('a conversation is never thrown away', () => {
  it.each(['command', 'output', 'dictate', 'send', 'stop', 'unplug'])('%s ends it and saves it', async (step) => {
    await EVENTS.conversation()
    await flush(300)
    expect(open).toBe(1)
    await EVENTS[step]()
    await flush(300)
    expect(open).toBe(0)
    expect(conversationSave).toHaveBeenCalledTimes(1)
  })

  it('Escape in another program does not touch it', async () => {
    await EVENTS.conversation()
    await flush(300)
    await EVENTS.escape()
    await flush(300)
    expect(open).toBe(1)
  })
})

describe('the command hotkey during a dictation', () => {
  beforeEach(() => { for (const f of Object.values(drafts)) f.mockClear() })

  it('keeps the dictation in the history', async () => {
    await EVENTS.dictate()
    await flush(300)
    await EVENTS.command()
    await flush(1)
    expect(open).toBe(0)
    expect(drafts.recoverDraft).toHaveBeenCalledTimes(1)
    expect(drafts.dropDraft).not.toHaveBeenCalled()
  })

  it('Escape still throws it away', async () => {
    await EVENTS.dictate()
    await flush(300)
    await EVENTS.escape()
    await flush(1)
    expect(drafts.recoverDraft).not.toHaveBeenCalled()
    expect(drafts.dropDraft).toHaveBeenCalledTimes(1)
  })
})

it('Undo after Escape: the microphone is closed the whole time, and the text comes after all', async () => {
  paste.mockClear()
  await EVENTS.dictate()
  await flush(3000)
  expect(open).toBe(1)
  await EVENTS.escape()
  await flush(1)
  expect(open).toBe(0)
  expect(bus.tray).toBe(false)
  const undo = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!
  await act(async () => { undo.click() })
  await flush(500)
  expect(open).toBe(0)
  expect(paste as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledWith('two words', expect.objectContaining({ onlyInTarget: true }))
})

it('Escape still cancels after the settings were saved in the middle of a dictation', async () => {
  await EVENTS.dictate()
  await flush(300)
  reRegister()
  expect(bus.shortcuts.has('Escape')).toBe(true)
  await EVENTS.escape()
  await flush(1)
  expect(open).toBe(0)
})

describe('the "Pasted" confirmation', () => {
  const dictateOnce = async (): Promise<void> => { await EVENTS.dictate(); await flush(300); await EVENTS.dictate(); await flush(1) }

  it('is on screen after the paste, then the bar goes away', async () => {
    await dictateOnce()
    expect(paste).toHaveBeenCalledTimes(1)
    expect(view.container.textContent).toContain('Pasted2 words')
    expect(bus.visible).toBe(true)
    await flush(2000)
    expect(bus.visible).toBe(false)
    expect(view.container.textContent).toBe('')
  })

  it('gives way to a new recording at once', async () => {
    await dictateOnce()
    await EVENTS.dictate()
    await flush(300)
    expect(view.container.textContent).not.toContain('Pasted')
    check('second dictation')
    await flush(3000) // the old timer must not hide the new recording
    check('second dictation, later')
    expect(open).toBe(1)
  })

  it('is not shown when nothing was pasted', async () => {
    paste.mockResolvedValueOnce(false)
    await dictateOnce()
    expect(view.container.textContent).not.toContain('Pasted')
    expect(bus.visible).toBe(false)
  })
})

it('closes the stream when the recorder cannot be created', async () => {
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported = (): boolean => true; constructor() { throw new Error('no encoder') } })
  await EVENTS.dictate()
  await flush(300)
  expect(tracks).toHaveLength(1)
  expect(open).toBe(0)
  expect(bus.visible).toBe(false)
})

describe('one owner in the source', () => {
  it('only useDictation opens audio streams', () => {
    const root = resolve(__dirname, '../src/renderer')
    const users = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /\.(getUserMedia|getDisplayMedia)\(/.test(readFileSync(join(root, f), 'utf8')))
      .map((f) => f.replace(/\\/g, '/'))
    expect(users).toEqual(['hooks/useDictation.ts'])
  })
})

describe('a pause in a conversation', () => {
  const settle = async (): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, 60)) }) }
  const button = (label: string): HTMLElement | undefined => [...document.querySelectorAll('button')].find((b) => b.textContent === label)

  it('records nothing in between, hands over what came before, and the length is only what was recorded', async () => {
    recorderLog = []
    await act(async () => { await startConversation() })
    await settle()
    const started = conversationState().startedAt!
    const from = Date.now()
    await act(async () => { button('Pause')!.click() })
    expect(recorderLog).toEqual(['data', 'pause'])
    expect(tracks.at(-1)!.enabled).toBe(false)
    expect(document.body.textContent).toContain('Paused, nothing is recorded')
    expect(conversationState()).toMatchObject({ active: true, pausedAt: expect.any(Number) })
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)) })
    await act(async () => { button('Resume')!.click() })
    expect(recorderLog).toEqual(['data', 'pause', 'resume true'])
    const paused = Date.now() - from
    const moved = conversationState().startedAt! - started
    expect(moved).toBeGreaterThanOrEqual(1150)
    expect(moved).toBeLessThanOrEqual(paused)
    expect(conversationState().pausedAt).toBeUndefined()
    expect(drafts.notePaused).toHaveBeenCalledWith(expect.any(Number), moved)

    conversationSave.mockClear()
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="overlay-stop"]')!.click() })
    await settle()
    expect((conversationSave.mock.calls[0] as unknown[])[1]).toMatchObject({ duration: expect.any(Number) })
    expect(((conversationSave.mock.calls[0] as unknown[])[1] as { duration: number }).duration).toBeLessThan(1)
    expect(open).toBe(0)
  })

  it('can be stopped while it is paused, and the next recording is not paused', async () => {
    conversationSave.mockClear()
    await act(async () => { await startConversation() })
    await settle()
    await act(async () => { pauseConversation(true) })
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="overlay-stop"]')!.click() })
    await settle()
    expect(conversationSave).toHaveBeenCalledTimes(1)
    expect(open).toBe(0)
    await act(async () => { await startConversation() })
    await settle()
    expect(conversationState().pausedAt).toBeUndefined()
    expect(button('Pause')).toBeTruthy()
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="overlay-stop"]')!.click() })
    await settle()
  })

  it('a dictation has no pause', async () => {
    await act(async () => { await bus.shortcuts.get('F1')!() })
    await settle()
    expect(button('Pause')).toBeUndefined()
    act(() => pauseConversation(true))
    expect(tracks.at(-1)!.enabled).toBe(true)
  })
})
