import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { NativeWindows } from '../src/main/dictation/nativeWindows'

/**
 * Where a dictated text may go. The desktop is simulated: windows with a process, one of them in front.
 * The real Windows calls (nativeWindows.ts) are only checked by hand.
 */
const h = vi.hoisted(() => ({
  windows: new Map<number, number>(),
  front: 0,
  refuses: false,
  passwords: new Set<number>(),
  /** Runs while the password check waits for its answer. */
  during: null as null | (() => void),
  keys: [] as Array<[string, number]>,
  notes: [] as string[],
  clipboard: 'BEFORE',
  settings: {} as Record<string, unknown>
}))
const native: NativeWindows = {
  getForeground: () => h.front,
  pidOf: (w) => h.windows.get(w) ?? 0,
  focus: (w) => { if (h.refuses || !h.windows.has(w)) return false; h.front = w; return true },
  isPasswordField: async (w) => { const yes = h.passwords.has(w); h.during?.(); return yes }
}
vi.mock('../src/main/dictation/nativeWindows', () => ({ nativeWindows: () => native }))
vi.mock('../src/main/dictation/overlayWindow', () => ({ isOverlayHandle: (w: number) => w === 99 }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings }))
vi.mock('child_process', () => ({
  execFile: (_f: string, args: string[], ...rest: unknown[]) => { if (args[0] === 'key') h.keys.push([args[1], h.front]); (rest.at(-1) as (e: null, out: string) => void)(null, '') }
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  clipboard: { writeText: (t: string) => { h.clipboard = t }, readText: () => h.clipboard, readHTML: () => '', readRTF: () => '', readImage: () => ({ isEmpty: () => true }), availableFormats: () => [], write: (d: { text: string }) => { h.clipboard = d.text } },
  systemPreferences: {},
  Notification: class { constructor(private o: { title: string; body: string }) {} show(): void { h.notes.push(`${this.o.title}: ${this.o.body}`) } }
}))

const EDITOR = 1, CHAT = 2, OVERLAY = 99
const real = Object.getOwnPropertyDescriptor(process, 'platform')!
let m: typeof import('../src/main/dictation/autoPaste')
const paste = async (target: unknown, more: object = {}): Promise<boolean> => {
  const p = m.autoPaste('spoken', { target: target as never, inHistory: () => true, ...more })
  await vi.advanceTimersByTimeAsync(1000)
  return p
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true }) // its keystroke can be faked
  Object.assign(h, { windows: new Map([[EDITOR, 10], [CHAT, 20], [OVERLAY, 5]]), front: EDITOR, refuses: false, passwords: new Set(), during: null, keys: [], notes: [], clipboard: 'BEFORE', settings: { lockTargetWindow: true } })
  vi.resetModules()
  m = await import('../src/main/dictation/autoPaste')
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); Object.defineProperty(process, 'platform', real) })

describe('the text goes to the window the dictation started in', () => {
  it('when the user is still there', async () => {
    expect(await paste(m.captureTargetWindow())).toBe(true)
    expect(h.keys).toEqual([['ctrl+v', EDITOR]])
    expect(h.notes).toEqual([])
  })

  it('when the user has gone to another one', async () => {
    const target = m.captureTargetWindow()
    h.front = CHAT
    expect(await paste(target)).toBe(true)
    expect(h.keys).toEqual([['ctrl+v', EDITOR]])
  })

  it('when a click on Stop put the bar in front', async () => {
    const target = m.captureTargetWindow()
    h.front = OVERLAY
    expect(await paste(target)).toBe(true)
    expect(h.keys).toEqual([['ctrl+v', EDITOR]])
  })
})

describe('nothing is pasted anywhere, the text stays on the clipboard, and the user is told', () => {
  const expectKept = (said: RegExp): void => {
    expect(h.keys).toEqual([])
    expect(h.clipboard).toBe('spoken')
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0]).toMatch(/^Not pasted: /)
    expect(h.notes[0]).toMatch(said)
    expect(h.notes[0]).toMatch(/clipboard/)
  }

  it.each([[true], [false]])('the window was closed (restore the clipboard: %s)', async (restoreClipboard) => {
    h.settings = { lockTargetWindow: true, restoreClipboard, clipboardRestoreDelayMs: 300 }
    const target = m.captureTargetWindow()
    h.windows.delete(EDITOR)
    h.front = CHAT
    expect(await paste(target)).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expectKept(/closed.*Recordings/)
  })

  it('another program got the same window number', async () => {
    const target = m.captureTargetWindow()
    h.windows.set(EDITOR, 77)
    expect(await paste(target)).toBe(false)
    expectKept(/closed/)
  })

  it('the system does not bring the window back', async () => {
    const target = m.captureTargetWindow()
    h.front = CHAT
    h.refuses = true
    expect(await paste(target)).toBe(false)
    expectKept(/could not get back/)
  })

  it('it is not known where the dictation started', async () => {
    h.front = OVERLAY
    const target = m.captureTargetWindow()
    expect(target).toBeNull()
    h.front = CHAT
    expect(await paste(target)).toBe(false)
    expectKept(/could not get back/)
  })

  it('the cursor is in a password field, also with the window setting off', async () => {
    h.passwords.add(EDITOR)
    expect(await paste(m.captureTargetWindow())).toBe(false)
    expectKept(/password field/)
    h.notes = []
    h.settings = { lockTargetWindow: false }
    expect(await paste(null)).toBe(false)
    expectKept(/password field/)
  })

  it('another window comes to the front during the password check', async () => {
    const target = m.captureTargetWindow()
    h.during = () => { h.front = CHAT }
    expect(await paste(target)).toBe(false)
    expectKept(/could not get back/)
  })

  it('does not promise a history entry that was not made', async () => {
    const target = m.captureTargetWindow()
    h.windows.delete(EDITOR)
    await paste(target, { inHistory: () => false })
    expect(h.notes[0]).not.toMatch(/Recordings/)
  })
})

it('a dictation that was given up while the paste waited touches no window', async () => {
  const target = m.captureTargetWindow()
  h.front = CHAT
  expect(await paste(target, { cancelled: () => true })).toBe(false)
  expect(h.front).toBe(CHAT)
  expect(h.keys).toEqual([])
  expect(h.notes).toEqual([])
})

it('with the setting off the text goes where the user is', async () => {
  h.settings = { lockTargetWindow: false }
  const target = m.captureTargetWindow()
  h.front = CHAT
  expect(await paste(target)).toBe(true)
  expect(h.keys).toEqual([['ctrl+v', CHAT]])
})

describe('Enter', () => {
  it('goes only to the window that got the text', async () => {
    await paste(m.captureTargetWindow())
    h.front = CHAT
    expect(m.sendEnter()).toBe(false)
    h.front = EDITOR
    expect(m.sendEnter()).toBe(true)
    expect(h.keys).toEqual([['ctrl+v', EDITOR], ['Return', EDITOR]])
  })

  it('"always" needs the window the dictation started in as well', async () => {
    h.settings = { lockTargetWindow: false }
    const target = m.captureTargetWindow()
    h.front = CHAT
    await paste(target)
    expect(m.sendEnter({ onlyIn: target })).toBe(false)
    expect(m.sendEnter()).toBe(true) // the "dictate and send" hotkey: the user asked for it here
  })
})

it('no window title is read, and nothing about the window is logged', async () => {
  const { readFileSync } = await import('fs')
  const src = readFileSync('src/main/dictation/nativeWindows.ts', 'utf8') + readFileSync('src/main/dictation/pasteTarget.ts', 'utf8')
  expect(src).not.toMatch(/GetWindowText|WM_GETTEXT|get_CurrentName/)
  await paste(m.captureTargetWindow())
  expect(JSON.stringify([...vi.mocked(console.log).mock.calls, ...vi.mocked(console.warn).mock.calls])).not.toMatch(/hwnd|pid/)
})

describe('how a password field is recognised', () => {
  const PASSWORD = 0x20
  it.each([
    ['a classic password box', 'Edit', PASSWORD, [], 'yes'],
    ['a classic text box', 'Edit', 0, [], 'no'],
    ['a password box of a .NET program', 'WindowsForms10.EDIT.app.0.141b42a_r9_ad1', PASSWORD, [], 'yes'],
    ['the same style bit on something else means nothing', 'Button', PASSWORD, ['Program'], 'ask'],
    ['a modern program', '', 0, ['ApplicationFrameWindow'], 'ask'],
    // One question makes these keep an accessibility tree up to date until they are closed.
    ['Chrome, Edge and programs built on them', 'Chrome_WidgetWin_1', 0, ['Chrome_WidgetWin_1'], 'no'],
    ['a program with a web page inside', 'HwndWrapper', 0, ['HwndWrapper', 'Chrome_WidgetWin_0'], 'no'],
    ['Firefox', '', 0, ['MozillaWindowClass'], 'no']
  ])('%s', async (_name, focusClass, style, classes, expected) => {
    const { passwordByWindow } = await vi.importActual<typeof import('../src/main/dictation/nativeWindows')>('../src/main/dictation/nativeWindows')
    expect(passwordByWindow(focusClass, style, classes)).toBe(expected)
  })
})
