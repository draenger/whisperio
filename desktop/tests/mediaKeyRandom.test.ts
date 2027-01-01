import { resolve } from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A media key as the dictation hotkey, with people, headsets and other programs that do things at random moments.
 * Only the edges are made up: the keys of the system (one that another program holds cannot be registered, and one
 * that is registered already cannot be registered again), the bar, the microphone and the provider.
 */
const OWN_FRAME = { senderFrame: { url: pathToFileURL(resolve(__dirname, '../src/renderer/dictation/overlay.html')).href }, sender: {} }

const h = vi.hoisted(() => ({
  shortcuts: new Map<string, () => unknown>(),
  taken: new Set<string>(),
  ipc: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
  settings: {} as Record<string, unknown>,
  pasted: [] as string[],
  bar: [] as Array<Record<string, unknown>>,
  toPage: (_channel: string, ..._args: unknown[]): void => {},
  barAfter: (): number => 0,
  readyAfter: (): number => 0
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', isPackaged: true },
  globalShortcut: {
    register: (key: string, fn: () => unknown) => {
      if (h.taken.has(key) || h.shortcuts.has(key)) return false
      h.shortcuts.set(key, fn)
      return true
    },
    unregister: (key: string) => h.shortcuts.delete(key),
    unregisterAll: () => h.shortcuts.clear(),
    isRegistered: (key: string) => h.shortcuts.has(key)
  },
  ipcMain: {
    on: (name: string, fn: never) => h.ipc.set(name, fn),
    handle: (name: string, fn: never) => h.ipc.set(name, fn),
    removeListener: () => {}, removeHandler: () => {}
  },
  clipboard: { readText: () => '' }
}))
vi.mock('../src/main/dictation/autoPaste', () => ({
  autoPaste: async (text: string) => { h.pasted.push(text.trim()); return true },
  captureTargetWindow: () => ({ hwnd: 7, pid: 70 }), restoreTargetWindow: vi.fn(), sendEnter: vi.fn(), goBackTo: vi.fn()
}))
vi.mock('../src/main/dictation/overlayWindow', () => ({
  showOverlay: vi.fn(), hideOverlay: vi.fn(), focusOverlay: vi.fn(), unfocusOverlay: vi.fn(), replaceRecorder: vi.fn(),
  ensureOverlayReady: () => new Promise((r) => setTimeout(() => r({}), h.readyAfter())), isRecorder: () => true,
  broadcastToOverlays: (channel: string, value: unknown) => {
    if (channel !== 'dictation:overlay-info' || !value) return
    h.bar.push(value as Record<string, unknown>)
    const id = (value as { sessionId?: number }).sessionId
    if (id !== undefined) setTimeout(() => h.ipc.get('dictation:bar-shown')!(OWN_FRAME, id), h.barAfter())
  },
  sendToPrimaryOverlay: (channel: string, ...args: unknown[]) => h.toPage(channel, ...args)
}))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings }))
vi.mock('../src/main/transcribe', () => ({ canTranscribe: () => true, rewriteClipboardForCommand: vi.fn() }))
vi.mock('../src/main/recordingStore', () => ({ getRecordings: () => [] }))
vi.mock('../src/main/recordingDrafts', () => ({ startDraft: vi.fn(), dropDraft: vi.fn(), releaseDraft: vi.fn(), recoverDraft: async () => false, notePaused: vi.fn() }))
vi.mock('../src/main/errorHandler', () => ({ notifyError: vi.fn(), notifyInfo: vi.fn(), handleCommandError: vi.fn() }))

const MEDIA = ['MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop']
const BACKUP = 'Ctrl+Shift+Space'

function dice(seed: number): (below: number) => number {
  return (below) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}

describe('a media key as the dictation hotkey, at random', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let mod: typeof import('../src/main/dictation/hotkeyManager')
  /** What the recording window was told, per dictation. */
  let started: number[]
  let stopped: number[]
  let cancelled: number
  let silentHeadset: boolean
  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const press = (key: string | null | undefined): void => {
    if (!key || (silentHeadset && MEDIA.includes(key) && started.length > stopped.length)) return
    void h.shortcuts.get(key)?.()
  }
  const use = (key: string, more = {}): void => {
    h.settings = { dictationHotkey: key, dictateAndSendHotkey: '', outputRecordingHotkey: '', commandHotkey: '', hotkeyMode: 'toggle', saveRecordings: false, recordingSounds: false, ...more }
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => {})
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.resetModules()
    Object.assign(h, { shortcuts: new Map(), taken: new Set(), ipc: new Map(), pasted: [], bar: [], barAfter: () => 0, readyAfter: () => 0 })
    started = []
    stopped = []
    cancelled = 0
    silentHeadset = false
    mod = await import('../src/main/dictation/hotkeyManager')
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each(Array.from({ length: 50 }, (_, i) => i + 1))('run %i: nothing starts or ends twice, and no dictation is lost', async (seed) => {
    const roll = dice(seed * 7919)
    let media = MEDIA[seed % 4]
    let latency = (): number => 50 + roll(2500)
    h.barAfter = () => roll(200)
    h.readyAfter = () => roll(3) * roll(60)
    silentHeadset = roll(3) === 0
    h.toPage = (channel, ...args) => {
      const id = args[0] as number
      if (channel === 'dictation:activate') started.push(id)
      if (channel === 'dictation:cancel') cancelled++
      if (channel === 'dictation:deactivate') {
        stopped.push(id)
        setTimeout(() => void h.ipc.get('dictation:result')!(OWN_FRAME, `text ${id}`, id), latency())
      }
    }
    if (roll(3) === 0) h.taken.add(media) // another program was there first
    use(media, roll(4) === 0 ? { hotkeyMode: 'hold' } : {})
    mod.registerHotkey()

    for (let step = 0; step < 25; step++) {
      const now = mod.getHotkeyStatus().dictation
      const what = roll(14)
      if (what < 6) press(roll(3) ? now.active : now.backup ?? now.active)
      else if (what === 6) { press(now.active); await pass(roll(60)); press(now.active) } // a quick double press
      else if (what === 7) { press(now.active); press(now.backup) } // both at the same moment
      else if (what === 8) h.taken.add(media)
      else if (what === 9) h.taken.clear()
      else if (what === 10) { // another hotkey is chosen: the keys are off meanwhile
        mod.pauseHotkeys()
        mod.listenForMediaKeys(() => {})
        await pass(roll(2000))
        media = MEDIA[roll(4)]
        mod.resumeHotkeys()
        use(media)
        mod.reRegisterHotkeys()
      } else if (what === 11) vi.setSystemTime(Date.now() + 3_600_000) // the computer slept
      else if (what === 12) { press(now.backup); await pass(roll(30)); press(now.active) }
      await pass(roll(4) === 0 ? roll(300) : 500 + roll(4000))
      expect(started.length - stopped.length - cancelled, 'one microphone at most').toBeLessThanOrEqual(1)
      const { active, backup } = mod.getHotkeyStatus().dictation
      expect(h.shortcuts.has(active!), `${active} works as Settings says`).toBe(true)
      if (MEDIA.includes(active!)) expect(h.shortcuts.has(backup!), 'the one from the keyboard works too').toBe(true)
    }
    latency = () => 100
    if (mod.getState() === 'recording') press(mod.getHotkeyStatus().dictation.backup ?? mod.getHotkeyStatus().dictation.active)
    await pass(60_000)
    expect(mod.getState()).toBe('idle')
    expect(started, 'started once each').toEqual([...new Set(started)])
    expect(stopped, 'ended once each').toEqual([...new Set(stopped)])
    expect(stopped.every((id) => started.includes(id))).toBe(true)
    expect(h.pasted, 'pasted once each').toEqual([...new Set(h.pasted)])
    // Only the second press after the question "Press again to cancel" may take a text away.
    const asked = h.bar.filter((b) => typeof b.notice === 'string').length
    expect(started.length - h.pasted.length).toBeLessThanOrEqual(asked)
    expect(started.length).toBeGreaterThan(0)
  })

  it.each(MEDIA)('%s is taken at the start and free later: choosing it once more is enough', async (media) => {
    h.taken.add(media)
    use(media)
    mod.registerHotkey()
    expect(mod.getHotkeyStatus().dictation).toEqual({ wanted: media, active: BACKUP })
    h.taken.clear()
    const heard = vi.fn()
    mod.pauseHotkeys()
    mod.listenForMediaKeys(heard)
    press(media)
    expect(heard).toHaveBeenCalledWith(media)
    mod.resumeHotkeys() // the same key as before, so nothing is saved
    expect(mod.getHotkeyStatus().dictation).toEqual({ wanted: media, active: media, backup: BACKUP })
    press(media)
    await pass(10)
    expect([mod.getState(), heard.mock.calls.length]).toEqual(['recording', 1])
  })

  it.each([['MediaPlayPause', 'dictateAndSendHotkey'], ['Ctrl+MediaPlayPause', 'dictationHotkey']])('"Hold to talk" with %s as %s: the bar does not ask to let go', async (key, field) => {
    use('F9', { hotkeyMode: 'hold', [field]: key })
    mod.registerHotkey()
    press(key)
    await pass(50)
    expect(mod.getState()).toBe('recording')
    expect(h.bar.at(-1)).toMatchObject({ hold: false })
    press(key)
    await pass(10)
    expect(mod.getState()).toBe('transcribing')
  })
})
