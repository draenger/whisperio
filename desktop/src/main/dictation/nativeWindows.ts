/**
 * The few Windows calls behind "paste where the dictation started" (pasteTarget.ts).
 * Window titles and contents are never read: only handles, process ids, and whether the
 * focused field is a password field.
 */
export interface NativeWindows {
  /** Handle of the window in front, or 0. */
  getForeground(): number
  /** Process that owns the window; 0 when there is no such window. */
  pidOf(hwnd: number): number
  /** Bring the window to the front. True only if it now is there. */
  focus(hwnd: number): boolean
  /** True when the system says that the cursor in this window is in a password field. No answer counts as no; browsers are not asked. */
  isPasswordField(hwnd: number): Promise<boolean>
}

const PASSWORD_CHECK_MS = 400
const PTR = 8 // the app is built for 64-bit Windows only

let loaded: NativeWindows | null | undefined

/** Null on other systems, or when the calls cannot be loaded. */
export function nativeWindows(): NativeWindows | null {
  if (loaded === undefined) {
    try {
      loaded = process.platform === 'win32' ? load() : null
    } catch (err) {
      console.warn('[Whisperio] Window calls unavailable:', (err as Error)?.message)
      loaded = null
    }
  }
  return loaded
}

function load(): NativeWindows {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi')
  const user32 = koffi.load('user32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()')
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t hWnd, _Out_ uint32_t *pid)')
  const IsIconic = user32.func('int __stdcall IsIconic(intptr_t hWnd)')
  const IsHungAppWindow = user32.func('int __stdcall IsHungAppWindow(intptr_t hWnd)')
  const ShowWindow = user32.func('int __stdcall ShowWindow(intptr_t hWnd, int nCmdShow)')
  const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr_t hWnd)')
  const AttachThreadInput = user32.func('int __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, int fAttach)')
  const GetCurrentThreadId = kernel32.func('uint32_t __stdcall GetCurrentThreadId()')
  const keybd_event = user32.func('void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)')
  const SW_RESTORE = 9
  const KEYEVENTF_KEYUP = 0x0002
  // An unassigned key: no program reacts to it, but the process that sent the last input
  // is allowed to change the window in front.
  const VK_UNASSIGNED = 0xe8

  const front = (): number => Number(GetForegroundWindow())
  const pidOf = (h: number): number => {
    const pid = [0]
    return GetWindowThreadProcessId(h, pid) ? pid[0] : 0
  }

  return {
    getForeground: front,
    pidOf,
    isPasswordField: passwordCheck(koffi, user32, GetWindowThreadProcessId),
    focus: (h) => {
      if (!pidOf(h) || IsHungAppWindow(h)) return false
      if (IsIconic(h)) ShowWindow(h, SW_RESTORE)
      SetForegroundWindow(h)
      if (front() === h) return true
      // Windows holds back a program in the background: share the input queue of the window in front.
      const now = front()
      const thread = now && !IsHungAppWindow(now) ? GetWindowThreadProcessId(now, [0]) : 0
      const me = GetCurrentThreadId()
      if (thread && thread !== me) {
        AttachThreadInput(me, thread, 1)
        try {
          SetForegroundWindow(h)
        } finally {
          AttachThreadInput(me, thread, 0)
        }
        if (front() === h) return true
      }
      keybd_event(VK_UNASSIGNED, 0, 0, 0)
      keybd_event(VK_UNASSIGNED, 0, KEYEVENTF_KEYUP, 0)
      SetForegroundWindow(h)
      return front() === h
    }
  }
}

const ES_PASSWORD = 0x20

/**
 * What the windows alone tell. A classic edit box answers by its style. Browsers, and programs with a web page
 * inside, must not be asked at all: one UI Automation question makes them keep an accessibility tree until they are
 * closed (measured in Chrome on a busy page: 8 % of a core before, 48 % after), and the first answer was wrong anyway.
 * `classes` = the window and everything in it.
 */
export function passwordByWindow(focusClass: string, focusStyle: number, classes: string[]): 'yes' | 'no' | 'ask' {
  if (/edit/i.test(focusClass)) return (focusStyle & ES_PASSWORD) !== 0 ? 'yes' : 'no'
  return [focusClass, ...classes].some((c) => /^(Chrome_|Mozilla)/.test(c)) ? 'no' : 'ask'
}

/** Asks the windows first, and UI Automation only when they do not tell. One question per paste. */
/* eslint-disable @typescript-eslint/no-explicit-any */
function passwordCheck(koffi: any, user32: any, threadOf: any): (hwnd: number) => Promise<boolean> {
  const GetGUIThreadInfo = user32.func('int __stdcall GetGUIThreadInfo(uint32_t idThread, _Inout_ uint8_t *info)')
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hWnd, _Out_ uint8_t *name, int max)')
  const GetWindowLongW = user32.func('int32_t __stdcall GetWindowLongW(intptr_t hWnd, int nIndex)')
  const GWL_STYLE = -16
  const EnumChild = koffi.proto('int __stdcall WhisperioEnumChild(intptr_t hWnd, intptr_t param)')
  const EnumChildWindows = user32.func('__stdcall', 'EnumChildWindows', 'int', ['intptr_t', koffi.pointer(EnumChild), 'intptr_t'])
  const classOf = (hwnd: number): string => {
    const name = Buffer.alloc(512)
    return name.toString('utf16le', 0, GetClassNameW(hwnd, name, 256) * 2)
  }
  const byWindow = (hwnd: number): 'yes' | 'no' | 'ask' => {
    const info = Buffer.alloc(72) // GUITHREADINFO
    info.writeUInt32LE(72, 0)
    const field = GetGUIThreadInfo(threadOf(hwnd, [0]), info) ? Number(info.readBigInt64LE(16)) : 0 // hwndFocus
    const classes = [classOf(hwnd)]
    EnumChildWindows(hwnd, (child: number | bigint) => { classes.push(classOf(Number(child))); return 1 }, 0)
    return passwordByWindow(field ? classOf(field) : '', field ? GetWindowLongW(field, GWL_STYLE) : 0, classes)
  }

  const ole32 = koffi.load('ole32.dll')
  const CoIncrementMTAUsage = ole32.func('int32_t __stdcall CoIncrementMTAUsage(_Out_ void **cookie)')
  const CoCreateInstance = ole32.func(
    'int32_t __stdcall CoCreateInstance(const uint8_t *clsid, void *outer, uint32_t context, const uint8_t *iid, _Out_ void **out)'
  )
  const GetObject = koffi.proto('int32_t __stdcall WhisperioGetObject(void *self, _Out_ void **out)')
  const GetInt = koffi.proto('int32_t __stdcall WhisperioGetInt(void *self, _Out_ int32_t *out)')
  const Release = koffi.proto('uint32_t __stdcall WhisperioRelease(void *self)')
  // Places in the method tables of IUIAutomation and IUIAutomationElement (UIAutomationClient.h).
  const GET_FOCUSED_ELEMENT = 8
  const GET_CURRENT_IS_PASSWORD = 35
  const RELEASE = 2
  const method = (object: unknown, place: number, proto: unknown): any =>
    koffi.decode(koffi.decode(koffi.decode(object, 'void *'), place * PTR, 'void *'), proto)
  // On a worker thread: another program answers these calls, and it may be slow.
  const call = (fn: any, ...args: unknown[]): Promise<number> =>
    new Promise((resolve, reject) => fn.async(...args, (err: Error | null, result: number) => (err ? reject(err) : resolve(result))))

  let automation: Promise<unknown> | null = null
  const start = async (): Promise<unknown> => {
    CoIncrementMTAUsage([null]) // lets the worker threads use COM
    const out = [null]
    const result = await call(CoCreateInstance, CLSID_CUIAutomation, null, 1, IID_IUIAutomation, out)
    if (result !== 0 || !out[0]) throw new Error(`UI Automation ${result}`)
    return out[0]
  }
  const ask = async (): Promise<boolean> => {
    const uia = await (automation ??= start())
    const element: unknown[] = [null]
    if ((await call(method(uia, GET_FOCUSED_ELEMENT, GetObject), uia, element)) !== 0 || !element[0]) return false
    try {
      const yes = [0]
      return (await call(method(element[0], GET_CURRENT_IS_PASSWORD, GetInt), element[0], yes)) === 0 && yes[0] !== 0
    } finally {
      method(element[0], RELEASE, Release)(element[0])
    }
  }

  let asking = false
  return async (hwnd) => {
    const known = byWindow(hwnd)
    if (known !== 'ask') return known === 'yes'
    if (asking) return false // an earlier question still waits for a program that hangs
    asking = true
    const answer = ask()
      .catch((err) => { console.warn('[Whisperio] Password field check failed:', (err as Error)?.message); return false })
      .finally(() => { asking = false })
    return Promise.race([answer, new Promise<boolean>((r) => setTimeout(() => r(false), PASSWORD_CHECK_MS))])
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A GUID as Windows keeps it in memory. */
function guid(text: string): Buffer {
  const b = Buffer.from(text.replace(/-/g, ''), 'hex')
  b.subarray(0, 4).reverse()
  b.subarray(4, 6).reverse()
  b.subarray(6, 8).reverse()
  return b
}
const CLSID_CUIAutomation = guid('ff48dba4-60ef-4201-aa87-54103eef594e')
const IID_IUIAutomation = guid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee')
