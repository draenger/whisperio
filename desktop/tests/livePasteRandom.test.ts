// @vitest-environment jsdom
import { createRequire } from 'module'
import { resolve } from 'path'
import { pathToFileURL } from 'url'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The hotkeys, the recording window, the pieces and the pasting of Windows together, with people who do things at
 * random moments. Only the edges are made up: the keys and windows of the system, the microphone, and the provider.
 * Every word has a number, so that a lost, repeated or misplaced one shows.
 */
const HOME = 7
const OTHER = 9
const OWN_FRAME = { senderFrame: { url: pathToFileURL(resolve(__dirname, '../src/renderer/dictation/overlay.html')).href }, sender: {} }

const h = vi.hoisted(() => ({
  shortcuts: new Map<string, () => unknown>(),
  ipc: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
  clipboard: '',
  notices: [] as string[],
  front: 7,
  password: false,
  toPage: (_channel: string, ..._args: unknown[]): void => {},
  bar: {} as Record<string, unknown>,
  heard: null as ((frames: number[]) => void) | null,
  settings: {} as Record<string, unknown>
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', isPackaged: true },
  globalShortcut: {
    register: (key: string, fn: () => unknown) => { h.shortcuts.set(key, fn); return true },
    unregister: (key: string) => h.shortcuts.delete(key),
    unregisterAll: () => h.shortcuts.clear(),
    isRegistered: (key: string) => h.shortcuts.has(key)
  },
  ipcMain: {
    on: (name: string, fn: never) => h.ipc.set(name, fn),
    handle: (name: string, fn: never) => h.ipc.set(name, fn),
    removeListener: () => {}, removeHandler: () => {}
  },
  clipboard: { readText: () => h.clipboard, writeText: (t: string) => { h.clipboard = t } },
  systemPreferences: {},
  Notification: class {
    constructor(private readonly o: { title: string; body: string }) {}
    show(): void { h.notices.push(`${this.o.title}: ${this.o.body}`) }
  }
}))
vi.mock('../src/main/dictation/nativeWindows', () => ({
  nativeWindows: () => ({
    getForeground: () => h.front,
    pidOf: (w: number) => w * 10,
    focus: (w: number) => { h.front = w; return true },
    isPasswordField: async () => h.password
  })
}))
vi.mock('../src/main/dictation/overlayWindow', () => ({
  showOverlay: vi.fn(), hideOverlay: vi.fn(), focusOverlay: vi.fn(), unfocusOverlay: vi.fn(), replaceRecorder: vi.fn(),
  ensureOverlayReady: async () => ({}), isRecorder: () => true, isOverlayHandle: () => false,
  broadcastToOverlays: (channel: string, value: unknown) => {
    h.bar[channel] = value
    const id = (value as { sessionId?: number } | null)?.sessionId
    if (channel === 'dictation:overlay-info' && id !== undefined) h.ipc.get('dictation:bar-shown')!(OWN_FRAME, id)
  },
  sendToPrimaryOverlay: (channel: string, ...args: unknown[]) => h.toPage(channel, ...args)
}))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings }))
vi.mock('../src/main/transcribe', () => ({ canTranscribe: () => true, rewriteClipboardForCommand: vi.fn() }))
vi.mock('../src/main/recordingStore', () => ({ getRecordings: () => [] }))
vi.mock('../src/main/recordingDrafts', () => ({ startDraft: vi.fn(), dropDraft: vi.fn(), releaseDraft: vi.fn(), recoverDraft: async () => false, notePaused: vi.fn() }))
vi.mock('../src/main/errorHandler', () => ({
  notifyError: (t: string, b: string) => h.notices.push(`${t}: ${b}`), notifyInfo: (t: string, b: string) => h.notices.push(`${t}: ${b}`), handleCommandError: vi.fn()
}))
vi.mock('../src/renderer/audio/level', () => ({ watchLevel: (_s: unknown, _r: unknown, heard: never) => { h.heard = heard; return () => { h.heard = null } } }))
// The "sound" of these tests is the list of the words, so two recordings are joined by putting one behind the other.
vi.mock('../src/renderer/audio/webmToWav', () => ({
  webmToWav: async (b: ArrayBuffer) => b,
  joinToWav: async (all: ArrayBuffer[]) => new TextEncoder().encode(all.map((b) => new TextDecoder().decode(b)).join(' ')).buffer
}))

/** Recorders that are running get every word; one that is stopped gives what it got. */
const recorders = new Set<FakeRecorder>()
class FakeRecorder {
  static isTypeSupported = (): boolean => true
  state = 'inactive'
  mimeType = 'audio/webm'
  words: string[] = []
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  stream = {}
  start(): void { this.state = 'recording'; recorders.add(this) }
  stop(): void {
    this.state = 'inactive'
    recorders.delete(this)
    this.ondataavailable?.({ data: new Blob([this.words.join(' ').padEnd(1200)]) })
    this.onstop?.()
  }
}
const wordsOf = (audio: ArrayBuffer | Uint8Array): string => new TextDecoder().decode(audio as Uint8Array).match(/w\d+/g)?.join(' ') ?? ''

const numbers = (text: string): number[] => [...text.matchAll(/w(\d+)/g)].map((m) => Number(m[1]))
function dice(seed: number): (below: number) => number {
  return (below) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}

const KEYBOARD = 'Ctrl+Shift+Space'
describe.each([
  ['"Paste while I speak"', true, KEYBOARD],
  ['"Paste while I speak" with a media key', true, 'MediaPlayPause'],
  ['a usual dictation', false, KEYBOARD]
])('%s, at random', (_, live, hotkey) => {
  const ours = [...new Set([hotkey, KEYBOARD])]
  const windows: Record<number, string> = {}
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let mod: typeof import('../src/main/dictation/hotkeyManager')
  let word = 0
  let fails = (): boolean => false
  let latency = (): number => 500

  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  /** In turns, when there are two: some headsets go silent, and then the keyboard ends what they began. */
  let turn = 0
  const press = (key = ours[turn++ % ours.length]): void => { void h.shortcuts.get(key)?.() }
  const say = async (): Promise<void> => {
    for (const r of recorders) r.words.push(`w${word}`)
    word++
    for (let i = 0; i < 4; i++) { h.heard?.([-25, -25]); await pass(100) }
  }
  const pause = async (ms: number): Promise<void> => { for (let t = 0; t < ms; t += 100) { h.heard?.([-70, -70]); await pass(100) } }
  const provider = async (audio: ArrayBuffer | Uint8Array): Promise<string> => {
    const text = wordsOf(audio)
    const bad = fails()
    await new Promise((r) => setTimeout(r, latency()))
    if (bad) throw new Error('Groq API error 500')
    return text
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => {})
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const load = createRequire(import.meta.url)
    let ctrl = false
    const keybd = (key: number, _scan: number, flags: number): void => {
      if (key === 0x11) ctrl = flags === 0
      if (key === 0x56 && flags === 0 && ctrl) windows[h.front] += h.clipboard
    }
    load.cache[load.resolve('koffi')] = { exports: { load: () => ({ func: () => keybd }) }, loaded: true } as never
    vi.resetModules()
    Object.assign(h, { shortcuts: new Map(), ipc: new Map(), clipboard: '', notices: [], front: HOME, password: false, bar: {}, heard: null })
    h.settings = { dictationHotkey: hotkey, livePaste: live, lockTargetWindow: true, recordingSounds: false, saveRecordings: false, providerChain: ['groq'] }
    Object.assign(windows, { [HOME]: '', [OTHER]: '' })
    word = 0
    mod = await import('../src/main/dictation/hotkeyManager')
    const { withCancel } = await import('../src/main/stt/cancel')
    const { releaseAudio } = await import('../src/main/dictation/unsaved')
    // What main/index.ts does with the audio.
    const transcribe = async (clip: Parameters<typeof mod.holdUnsavedAudio>[1], session: number): Promise<string> => {
      mod.holdUnsavedAudio(session, clip)
      try {
        const text = await withCancel(session, () => provider(clip.audio.buffer))
        releaseAudio(session)
        return text
      } catch (err) {
        mod.audioFailed(session, 'why')
        throw err
      }
    }
    mod.setUnsavedActions({ transcribe, save: async () => true })
    mod.registerHotkey()

    vi.stubGlobal('MediaRecorder', FakeRecorder)
    recorders.clear()
    const track = { stop: () => {}, label: 'mic' }
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }) } })
    const tell = (name: string) => (...args: unknown[]) => h.ipc.get(name)!(OWN_FRAME, ...args)
    Object.assign(window, { api: {
      settings: { load: async () => ({ ...h.settings }) },
      recordings: { save: vi.fn(), update: vi.fn() },
      dictation: {
        reportMicLive: tell('dictation:mic-live'), appendDraft: async () => {}, reportError: async (t: string, b: string) => { h.notices.push(`${t}: ${b}`) },
        sendResult: async (...a: unknown[]) => tell('dictation:result')(...a), requestStop: tell('dictation:stop'),
        sendPiece: (id: number, audio: ArrayBuffer) => mod.acceptPiece(id, ({ cancelKey }) => withCancel(cancelKey, () => provider(audio))),
        transcribe: (audio: ArrayBuffer, filename: string, _wav: unknown, _rec: unknown, id: number) => {
          const said = mod.saidLive(id)
          return transcribe({ audio: { buffer: Buffer.from(audio), filename }, wav: null, context: null, at: 0, seconds: 0, wentTo: [], ...(said?.text ? { before: said.text } : {}) }, id)
        }
      }
    } })
    const { useDictation } = await import('../src/renderer/hooks/useDictation')
    const page = renderHook(() => useDictation()).result
    h.toPage = (channel, ...args) => {
      const p = page.current
      if (channel === 'dictation:activate') void p.startRecording(args[0] as number, args[1] === true)
      if (channel === 'dictation:deactivate') void p.stopAndTranscribe(args[0] as number)
      if (channel === 'dictation:cancel') p.cancelRecording()
      if (channel === 'dictation:set-aside') p.setAside()
      if (channel === 'dictation:undo') void p.undoCancel(args[0] as number)
      if (channel === 'dictation:forget') p.forgetRecording()
    }
  })
  afterEach(() => {
    cleanup()
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const inOrder = (what: string): void => {
    const got = numbers(windows[HOME])
    expect(got, `${what}: once each, and in order`).toEqual([...new Set(got)].sort((a, b) => a - b))
    expect(windows[OTHER], `${what}: nothing in another window`).toBe('')
  }
  const missing = (from: number): number[] => Array.from({ length: word - from }, (_, i) => from + i).filter((n) => !numbers(windows[HOME]).includes(n))

  it.each(Array.from({ length: 50 }, (_, i) => i + 1))('run %i: no word is lost without a sign, comes twice or goes to another window', async (seed) => {
    const roll = dice(seed * 7919)
    const failing = roll(3) === 0
    let broken = false
    fails = () => (broken ||= failing && roll(3) === 0) && roll(4) > 0
    latency = () => 50 + roll(seed % 5 === 0 ? 9000 : 2500)
    press()
    await pass(50)
    expect(mod.getState()).toBe('recording')
    const escapeIn = roll(4) === 0 ? 1 + roll(5) : -1
    const silent = roll(12) === 0
    let escaped = false
    for (let part = 0, parts = 2 + roll(6); part < parts && !escaped; part++) {
      for (let i = 0, n = silent ? 0 : 1 + roll(14); i < n; i++) await say()
      if (roll(4) === 0) h.front = h.front === HOME ? OTHER : HOME
      await pause(200 + roll(3000))
      if (roll(6) === 0) h.front = HOME
      if (part === escapeIn) {
        press('Escape')
        escaped = true
      }
    }
    if (!escaped) press()
    await pass(0)
    if (escaped) {
      const offered = h.bar['dictation:undo-offer']
      if (missing(0).length > 0 && word > 5) expect(offered, 'the words that are not pasted are offered').toBeTruthy()
      if (roll(2) === 0) {
        await pass(roll(5000))
        press('Ctrl+Alt+Enter')
      } else {
        await pass(7000)
        inOrder('after Escape')
        expect([...h.shortcuts.keys()]).toEqual(ours)
        return
      }
    }
    await pass(40_000)
    inOrder('at the end')
    expect(mod.getState()).toBe('idle')
    if (missing(0).length > 0) {
      expect(h.bar['dictation:unsaved'], `words ${missing(0)} are not pasted, so the bar has them`).toBe(1)
      fails = () => false
      h.ipc.get('dictation:unsaved-action')!(OWN_FRAME, 'retry')
      await pass(40_000)
      inOrder('after "Try again"')
    }
    expect(missing(0)).toEqual([])
    expect([...h.shortcuts.keys()], 'the other keys belong to the other programs again').toEqual(ours)
  })

  it('a window that takes no text is named once, at the end, and the whole text is on the clipboard', async () => {
    h.password = true
    press()
    await pass(50)
    for (let part = 0; part < 3; part++) {
      for (let i = 0; i < 12; i++) await say()
      await pause(1500)
    }
    expect(h.notices).toEqual([])
    press()
    await pass(10_000)
    expect(h.notices).toEqual([expect.stringContaining('password field')])
    expect(windows[HOME]).toBe('')
    expect(numbers(h.clipboard)).toHaveLength(36)
  })

  it('the hotkey and "Undo" at 30 random moments around pasting: every text comes once, and the keys go back', async () => {
    const roll = dice(20270101)
    fails = () => false
    latency = () => 300
    let started = 0
    for (let round = 0; round < 30; round++) {
      const from = word
      if (mod.getState() === 'idle') press()
      await pass(50)
      expect(mod.getState(), `round ${round}`).toBe('recording')
      started++
      for (let i = 0; i < 8; i++) await say()
      if (round % 3 === 2) {
        press('Escape')
        await pass(roll(7000))
        const inTime = h.shortcuts.has('Ctrl+Alt+Enter')
        press('Ctrl+Alt+Enter')
        await pass(8000)
        expect(missing(from).length, `round ${round}`).toBe(inTime ? 0 : 8)
      } else {
        press()
        await pass(450 + roll(900)) // somewhere between "being transcribed" and "pasted"
        const before = mod.getState()
        press()
        await pass(3500)
        expect(missing(from), `round ${round}, pressed while ${before}`).toEqual([])
        // Asked "press again to cancel" while it was transcribed; in every other case the next recording runs.
        expect(mod.getState(), `round ${round}, pressed while ${before}`).toBe(before === 'transcribing' ? 'idle' : 'recording')
      }
      inOrder(`round ${round}`)
      if (mod.getState() === 'idle') expect([...h.shortcuts.keys()]).toEqual(ours)
      await pass(1000)
    }
    expect(started).toBe(30)
  })
})
