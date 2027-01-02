// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SettingsForm } from '../src/renderer/components/settings/SettingsForm'
import { hotkeyProblem } from '../src/shared/hotkey'

/**
 * A person chooses a new hotkey 200 times: other keys every time, let go in any order, held so long that the
 * keyboard repeats them, while main sends news that draw Settings again. What is saved is what was pressed.
 */
const RUNS = 200
function randomOf(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Key { code: string; key: string; name: string }
const MODIFIERS: Key[] = [
  { code: 'ControlLeft', key: 'Control', name: 'Ctrl' }, { code: 'AltLeft', key: 'Alt', name: 'Alt' },
  { code: 'ShiftLeft', key: 'Shift', name: 'Shift' }, { code: 'MetaLeft', key: 'Meta', name: 'Meta' }
]
const KEYS: Key[] = [
  ...[...'abcdefghijklmnopqrstuvwxyz'].map((c) => ({ code: `Key${c.toUpperCase()}`, key: c, name: c.toUpperCase() })),
  ...[...'0123456789'].map((c) => ({ code: `Digit${c}`, key: c, name: c })),
  ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, key: `F${i + 1}`, name: `F${i + 1}` })),
  { code: 'Space', key: ' ', name: 'Space' }, { code: 'ArrowUp', key: 'ArrowUp', name: 'Up' }, { code: 'Insert', key: 'Insert', name: 'Insert' }
]

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('a new hotkey', () => {
  it(`is always what was pressed (${RUNS} random ones, Settings drawn again meanwhile)`, async () => {
    vi.useFakeTimers()
    const news: Record<string, (value: unknown) => void> = {}
    const listener = (name: string) => (cb: (value: unknown) => void) => { news[name] = cb; return () => {} }
    const save = vi.fn().mockResolvedValue({})
    // @ts-expect-error only what Settings asks for when it opens
    window.api = {
      settings: {
        load: vi.fn().mockResolvedValue({ providerChain: ['openai'], openaiApiKey: 'sk-test', dictationHotkey: 'F24', commandHotkey: '' }), save,
        keyStorageAvailable: vi.fn().mockResolvedValue(true), hotkeyStatus: vi.fn().mockResolvedValue(null),
        keyStates: vi.fn(async () => ({ openai: 'known' })), onKeyStates: listener('keys'), onHotkeysChanged: listener('hotkeys'),
        pauseHotkeys: vi.fn(), resumeHotkeys: vi.fn(), onSetTab: () => () => {}
      },
      window: { getVersion: vi.fn().mockResolvedValue('1.0.0'), minimize: vi.fn(), maximize: vi.fn(), close: vi.fn() },
      updater: { getStatus: vi.fn().mockResolvedValue({ status: 'idle', currentVersion: '1.0.0' }), check: vi.fn(), install: vi.fn(), onStatus: listener('update') },
      parakeet: { status: vi.fn().mockResolvedValue({ runtimeInstalled: false }) }
    }
    render(createElement(SettingsForm))
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    fireEvent.click(screen.getByText('Hotkeys'))

    const random = randomOf(20270102)
    const pick = <T,>(from: T[]): T => from[Math.floor(random() * from.length)]
    const shuffled = <T,>(list: T[]): T[] => list.map((v) => [random(), v] as const).sort((a, b) => a[0] - b[0]).map(([, v]) => v)
    let percent = 0
    let drawnAgain = 0
    const maybeNews = async (): Promise<void> => {
      if (random() < 0.5) return
      drawnAgain++
      await act(async () => pick([
        () => news.keys(undefined),
        () => news.hotkeys({ dictation: { wanted: 'F24', active: 'F24' }, send: { wanted: '', active: null }, command: { wanted: '', active: null }, output: { wanted: '', active: null } }),
        () => news.update({ status: 'downloading', percent: ++percent % 100, currentVersion: '1.0.0' })
      ])())
    }

    let saved = 'F24'
    let accepted = 0
    const wrong: string[] = []
    for (let run = 0; run < RUNS; run++) {
      // Mostly what can be a hotkey; the rest must leave the old one alone.
      const wanted = shuffled(MODIFIERS.filter(() => random() < 0.5))
      const key = pick(KEYS)
      const combo = [...MODIFIERS.filter((m) => wanted.includes(m)).map((m) => m.name), key.name].join('+')
      const down = new Set<string>()
      const flags = (): object => ({ ctrlKey: down.has('ControlLeft'), altKey: down.has('AltLeft'), shiftKey: down.has('ShiftLeft'), metaKey: down.has('MetaLeft') })

      fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
      for (const k of [...wanted, key]) {
        down.add(k.code)
        fireEvent.keyDown(window, { key: k.key, code: k.code, ...flags() })
        await maybeNews()
      }
      for (const k of shuffled([...wanted, key])) {
        // The last key that went down repeats as long as it is held, also after a modifier was let go.
        if (down.has(key.code) && random() < 0.5) fireEvent.keyDown(window, { key: key.key, code: key.code, repeat: true, ...flags() })
        await maybeNews()
        down.delete(k.code)
        fireEvent.keyUp(window, { key: k.key, code: k.code, ...flags() })
      }
      const fine = hotkeyProblem(combo) === null
      if (fine) { saved = combo; accepted++ }
      if (!screen.queryByLabelText('Change Dictation Hotkey')) {
        if (fine) wrong.push(`${combo}: refused`)
        fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' })
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      const sent = save.mock.calls.at(-1)?.[0].dictationHotkey ?? 'F24'
      if (sent !== saved) wrong.push(`${combo}: saved ${sent}, expected ${saved}`)
      saved = sent
    }
    expect(wrong).toEqual([])
    expect(accepted).toBeGreaterThan(RUNS / 3)
    expect(drawnAgain).toBeGreaterThan(RUNS)
  }, 60_000)
})
