import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ settings: {} as Record<string, string>, nativeTheme: { shouldUseDarkColors: true } }))
vi.mock('electron', () => ({ nativeTheme: h.nativeTheme }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => { if (h.settings.locked) throw new Error('locked'); return h.settings } }))
import { windowLook } from '../src/main/windowLook'

const tokens = readFileSync('docs/design/tokens.css', 'utf8')
const [dark, light] = [...tokens.matchAll(/--wsp-bg:\s*(#\w+)/g)].map((m) => m[1])

describe('a new window', () => {
  beforeEach(() => { h.nativeTheme.shouldUseDarkColors = true })
  it.each([
    [{ theme: 'light', accentColor: 'blue' }, true, light, 'light,blue'],
    [{ theme: 'dark' }, false, dark, 'dark,'],
    [{ theme: 'system' }, false, light, 'system,'],
    [{ theme: 'system' }, true, dark, 'system,'],
    [{ locked: 'yes' }, false, dark, 'dark,']
  ])('%j, system dark %s: %s', (settings, systemDark, color, look) => {
    h.settings = settings as Record<string, string>
    h.nativeTheme.shouldUseDarkColors = systemDark
    expect(windowLook()).toEqual({ backgroundColor: color, additionalArguments: [`--whisperio-look=${look}`] })
  })
})
