import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

/** Chromium's spell checker downloads dictionaries from a Google server. The app promises not to do that.
 * The proof is the traffic test in e2e/recording-safety.spec.ts; this only catches a new window early. */
describe('spell checker', () => {
  const read = (f: string): string => readFileSync(join(__dirname, '../src/main', f), 'utf8')

  it.each(['settingsWindow.ts', 'recordingsWindow.ts', 'dictation/overlayWindow.ts'])('is off in %s', (file) => {
    const windows = read(file).split('new BrowserWindow(').slice(1)
    expect(windows.length).toBeGreaterThan(0)
    for (const w of windows) expect(w).toMatch(/webPreferences: \{[^}]*spellcheck: false/)
  })

  it('is off for every session, also the one the updater makes for itself', () => {
    expect(read('index.ts')).toMatch(/app\.on\('session-created', noSpellChecker\)/)
  })

  it('is off for the session before any window opens', () => {
    const src = read('index.ts')
    const off = src.indexOf('noSpellChecker(session.defaultSession)')
    expect(off).toBeGreaterThan(0)
    expect(off).toBeLessThan(src.indexOf('initDictation(announceRecovered)'))
  })
})

describe('a second Whisperio process', () => {
  it('stops before it touches the profile of the running one', () => {
    const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const ready = src.slice(src.indexOf('app.whenReady().then('))
    const stop = ready.indexOf('if (!gotSingleInstanceLock) return')
    expect(stop).toBeGreaterThan(0)
    // Nothing but the function header and comments may come first.
    expect(ready.slice(ready.indexOf('{') + 1, stop).split('\n').every((l) => !l.trim() || l.trim().startsWith('//'))).toBe(true)
  })
})

describe('the recording bar', () => {
  it('gets frames only while it can be seen, because a painted frame is the proof that it is', () => {
    const src = readFileSync(join(__dirname, '../src/main/dictation/overlayWindow.ts'), 'utf8')
    expect(src).toMatch(/backgroundThrottling: true/)
  })
})
