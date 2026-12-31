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

  it('is off for the session before any window opens', () => {
    const src = read('index.ts')
    const off = src.indexOf('setSpellCheckerLanguages([])')
    expect(off).toBeGreaterThan(0)
    expect(off).toBeLessThan(src.indexOf('initDictation(announceRecovered)'))
  })
})
