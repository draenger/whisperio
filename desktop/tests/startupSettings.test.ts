import { vi, describe, it, expect, beforeEach } from 'vitest'

const mockLoadSettings = vi.fn()
const mockAreUnavailable = vi.fn(() => false)
vi.mock('../src/main/settingsManager', () => ({
  loadSettings: (...a: unknown[]) => mockLoadSettings(...a),
  areSettingsUnavailable: () => mockAreUnavailable()
}))

import { applyLaunchAtStartup, startsWithSystem, switchedOffInWindows } from '../src/main/startupSettings'

describe('applyLaunchAtStartup', () => {
  const app = { setLoginItemSettings: vi.fn(), getLoginItemSettings: vi.fn() }
  beforeEach(() => {
    vi.clearAllMocks()
    mockAreUnavailable.mockReturnValue(false)
    mockLoadSettings.mockReturnValue({ launchAtStartup: false, startupAsked: true })
  })

  it('applies the saved value when packaged and settings are readable', () => {
    expect(applyLaunchAtStartup(app, true, '/x/Whisperio.exe')).toBe(true)
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false, path: '/x/Whisperio.exe' })
  })

  it('does nothing when settings are unavailable (defaults must not re-enable autostart)', () => {
    mockLoadSettings.mockReturnValue({ launchAtStartup: true, startupAsked: true })
    mockAreUnavailable.mockReturnValue(true)
    expect(applyLaunchAtStartup(app, true, '/x/Whisperio.exe')).toBe(false)
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })

  it('does nothing when the settings are not the ones the user chose', () => {
    mockLoadSettings.mockReturnValue({ launchAtStartup: true, startupAsked: true, settingsUnknown: 'damaged' })
    expect(applyLaunchAtStartup(app, true, '/x/Whisperio.exe')).toBe(false)
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })

  it('leaves it as an earlier version set it until the person has answered the question', () => {
    mockLoadSettings.mockReturnValue({ launchAtStartup: false, startupAsked: false })
    expect(applyLaunchAtStartup(app, true, '/x/Whisperio.exe')).toBe(false)
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })

  it.each([
    ['registered, and switched off there', { openAtLogin: true, executableWillLaunchAtLogin: false }, 0],
    ['registered and on', { openAtLogin: true, executableWillLaunchAtLogin: true }, 1],
    ['not registered yet', { openAtLogin: false, executableWillLaunchAtLogin: false }, 1]
  ])('the switch of Windows belongs to the person: %s', (_name, inWindows, calls) => {
    mockLoadSettings.mockReturnValue({ launchAtStartup: true, startupAsked: true })
    app.getLoginItemSettings.mockReturnValue(inWindows)
    expect(applyLaunchAtStartup(app, true, 'W.exe', 'win32')).toBe(calls === 1)
    expect(app.setLoginItemSettings).toHaveBeenCalledTimes(calls)
  })

  it('Windows is asked only on Windows, and no answer changes nothing', () => {
    app.getLoginItemSettings.mockImplementation(() => { throw new Error('no') })
    expect(switchedOffInWindows(app, 'darwin', 'W')).toBe(false)
    expect(app.getLoginItemSettings).not.toHaveBeenCalled()
    expect(switchedOffInWindows(app, 'win32', 'W.exe')).toBe(false)
  })

  it('does nothing in dev (not packaged)', () => {
    expect(applyLaunchAtStartup(app, false, '/x/electron.exe')).toBe(false)
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })
})

describe('startsWithSystem', () => {
  it('asks Windows, and says "not known" everywhere else', () => {
    const app = { getLoginItemSettings: vi.fn(() => ({ executableWillLaunchAtLogin: false })) }
    expect(startsWithSystem(app, true, 'win32', 'W.exe')).toBe(false)
    expect(app.getLoginItemSettings).toHaveBeenCalledWith({ path: 'W.exe' })
    expect(startsWithSystem(app, false, 'win32', 'W.exe')).toBeNull()
    expect(startsWithSystem(app, true, 'darwin', 'W')).toBeNull()
  })
})

import { handleStartupFailure } from '../src/main/startupSettings'

describe('handleStartupFailure', () => {
  it('logs the full error, shows the error box, then exits 1', () => {
    const dialog = { showErrorBox: vi.fn() }
    const app = { exit: vi.fn() }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = new Error('boom')
    handleStartupFailure(err, dialog, app)
    expect(spy.mock.calls.flat()).toContain(err.stack)
    expect(dialog.showErrorBox).toHaveBeenCalledWith('Whisperio failed to start', 'boom')
    expect(app.exit).toHaveBeenCalledWith(1)
    spy.mockRestore()
  })

  it('still exits when the dialog throws', () => {
    const dialog = { showErrorBox: vi.fn(() => { throw new Error('no ui') }) }
    const app = { exit: vi.fn() }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => handleStartupFailure('x', dialog, app)).toThrow()
    expect(app.exit).toHaveBeenCalledWith(1)
  })
})
