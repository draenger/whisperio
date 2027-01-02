// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createElement, type CSSProperties } from 'react'
import { act, render, cleanup, fireEvent, screen, waitFor, configure } from '@testing-library/react'
import { GeneralTab } from '../src/renderer/components/settings/GeneralTab'
import { SettingsForm } from '../src/renderer/components/settings/SettingsForm'
import { SelfhostedSettings, type SelfhostedSettingsProps } from '../src/renderer/components/settings/SelfhostedSettings'
import { darkTheme } from '../src/renderer/theme'

/**
 * PACZKA 3: coverage for the two SettingsForm findings —
 *  1. The custom-model-URL download feature was fully implemented (ModelsTab)
 *     but unreachable (no nav entry rendered it). It has been ported into
 *     SelfhostedSettings, which already had a live nav path via the
 *     Providers tab -> "Local Model" -> cog. This proves the ported block
 *     still drives the real IPC (models.downloadCustom) with the entered
 *     values.
 *  2. settings.load() had no .catch, so a rejection stranded the window on
 *     "Loading..." forever. This proves a rejection now still clears the
 *     loading state (onto a retry screen) instead of hanging.
 *
 * No JSX (plain createElement calls) — same convention as
 * tests/CleanupPanel.test.ts / tests/UsagePanel.test.ts.
 */

const FAKE_STYLES = {
  container: {}, scrollArea: {}, sidebar: {}, sidebarLabel: {}, navItem: {}, navItemActive: {},
  versionBadge: {}, card: {}, cardTitle: {}, label: {}, input: {}, select: {}, textarea: {}, hint: {},
  footer: {}, button: {}
} as unknown as CSSProperties & Record<string, CSSProperties>

afterEach(() => cleanup())

function selfhostedProps(overrides: Partial<SelfhostedSettingsProps> = {}): SelfhostedSettingsProps {
  return {
    openaiBaseUrl: '',
    setOpenaiBaseUrl: vi.fn(),
    whisperModel: '',
    setWhisperModel: vi.fn(),
    sttApiKey: '',
    setSttApiKey: vi.fn(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    s: FAKE_STYLES as any,
    theme: darkTheme,
    ...overrides
  }
}

function mockModelsApi(overrides: {
  available?: ReturnType<typeof vi.fn>
  local?: ReturnType<typeof vi.fn>
  cancelDownload?: ReturnType<typeof vi.fn>
} = {}): { downloadCustom: ReturnType<typeof vi.fn>; cancelDownload: ReturnType<typeof vi.fn> } {
  const downloadCustom = vi.fn().mockResolvedValue('/tmp/custom-model.bin')
  const cancelDownload = overrides.cancelDownload ?? vi.fn().mockResolvedValue(true)
  // @ts-expect-error minimal test double — only models/server are exercised
  window.api = {
    models: {
      available: overrides.available ?? vi.fn().mockResolvedValue([]),
      local: overrides.local ?? vi.fn().mockResolvedValue([]),
      download: vi.fn(),
      delete: vi.fn(),
      downloadCustom,
      cancelDownload,
      onDownloadProgress: vi.fn().mockReturnValue(() => {})
    },
    server: {
      status: vi.fn().mockResolvedValue({ status: 'stopped', model: null, port: 8178, platform: 'darwin' }),
      start: vi.fn(),
      stop: vi.fn(),
      onStatusChanged: vi.fn().mockReturnValue(() => {})
    }
  }
  return { downloadCustom, cancelDownload }
}

// This form is large, and a busy computer needs more than the usual second to draw it.
configure({ asyncUtilTimeout: 8000 })
vi.setConfig({ testTimeout: 30_000 })

/** Main's side: keys from the first load are known, others are what the test says. */
let keyAnswers: Record<string, 'accepted' | 'refused'> = {}
let tellKeyStates = (): void => {}
const knownKeys = new Set<string>(['sk-test'])
const keyStates = async (keys: Record<string, string>): Promise<Record<string, string>> =>
  Object.fromEntries(Object.entries(keys).filter(([, k]) => !!k).map(([id, k]) => [id, keyAnswers[k] ?? (knownKeys.has(k) ? 'known' : 'new')]))
const onKeyStates = (cb: () => void): (() => void) => { tellKeyStates = cb; return () => {} }

describe('SelfhostedSettings — custom model URL (formerly-unreachable ModelsTab feature)', () => {
  it('renders the ported Custom Model URL fields next to the catalog list', async () => {
    mockModelsApi()
    render(createElement(SelfhostedSettings, selfhostedProps()))
    await waitFor(() => expect(screen.getByText('Custom model URL')).toBeTruthy())
    expect(screen.getByPlaceholderText('https://huggingface.co/user/repo/resolve/main/model.bin')).toBeTruthy()
  })

  it('calls window.api.models.downloadCustom with the entered URL and filename', async () => {
    const { downloadCustom } = mockModelsApi()
    render(createElement(SelfhostedSettings, selfhostedProps()))
    await waitFor(() => expect(screen.getByText('Custom model URL')).toBeTruthy())

    fireEvent.change(
      screen.getByPlaceholderText('https://huggingface.co/user/repo/resolve/main/model.bin'),
      { target: { value: 'https://huggingface.co/user/repo/resolve/main/model.bin' } }
    )
    fireEvent.change(
      screen.getByPlaceholderText('Filename (optional, auto-detected from URL)'),
      { target: { value: 'my-model' } }
    )
    fireEvent.click(screen.getByText('Download from URL'))

    await waitFor(() =>
      expect(downloadCustom).toHaveBeenCalledWith(
        'https://huggingface.co/user/repo/resolve/main/model.bin',
        'my-model.bin'
      )
    )
  })

  it('disables the download button until a URL is entered', async () => {
    mockModelsApi()
    render(createElement(SelfhostedSettings, selfhostedProps()))
    await waitFor(() => expect(screen.getByText('Custom model URL')).toBeTruthy())
    const button = screen.getByText('Download from URL') as HTMLButtonElement
    expect(button.disabled).toBe(true)

    fireEvent.change(
      screen.getByPlaceholderText('https://huggingface.co/user/repo/resolve/main/model.bin'),
      { target: { value: 'https://example.com/model.bin' } }
    )
    expect(button.disabled).toBe(false)
  })
})

describe('SelfhostedSettings — cancel an in-progress model download', () => {
  const MODEL = { id: 'ggml-base', name: 'Base', size: '142MB', description: '', filename: 'ggml-base.bin' }

  it('shows a Cancel button next to the progress percent while a model is downloading, and calls models.cancelDownload on click', async () => {
    const { cancelDownload } = mockModelsApi({
      available: vi.fn().mockResolvedValue([MODEL]),
      local: vi.fn().mockResolvedValue([{ id: MODEL.id, name: MODEL.name, filename: MODEL.filename, size: 0, downloaded: false }])
    })
    render(createElement(SelfhostedSettings, selfhostedProps()))
    await waitFor(() => expect(screen.getByText('Base')).toBeTruthy())

    // Kick off a download the same way the real UI does — click "Get".
    fireEvent.click(screen.getByText('Get'))
    await waitFor(() => expect(screen.getByText('0%')).toBeTruthy())
    expect(screen.getByText('Cancel')).toBeTruthy()

    fireEvent.click(screen.getByText('Cancel'))

    await waitFor(() => expect(cancelDownload).toHaveBeenCalledWith(MODEL.id))
    // Local download state clears once cancelled — back to the "Get" affordance.
    await waitFor(() => expect(screen.queryByText('Cancel')).toBeNull())
    expect(screen.getByText('Get')).toBeTruthy()
  })

  it('logs a warning but still clears local state when cancelDownload reports no active download', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { cancelDownload } = mockModelsApi({
      available: vi.fn().mockResolvedValue([MODEL]),
      local: vi.fn().mockResolvedValue([{ id: MODEL.id, name: MODEL.name, filename: MODEL.filename, size: 0, downloaded: false }]),
      cancelDownload: vi.fn().mockResolvedValue(false)
    })
    render(createElement(SelfhostedSettings, selfhostedProps()))
    await waitFor(() => expect(screen.getByText('Base')).toBeTruthy())

    fireEvent.click(screen.getByText('Get'))
    await waitFor(() => expect(screen.getByText('Cancel')).toBeTruthy())
    fireEvent.click(screen.getByText('Cancel'))

    await waitFor(() => expect(cancelDownload).toHaveBeenCalledWith(MODEL.id))
    expect(warn).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText('Cancel')).toBeNull())
    warn.mockRestore()
  })
})

describe('SelfhostedSettings — a download that fails', () => {
  it('says so and offers the model again', async () => {
    mockModelsApi({ available: vi.fn().mockResolvedValue([{ id: 'base', name: 'Base', filename: 'base.bin', size: '1 MB', description: '' }]) })
    window.api.models.download = vi.fn().mockRejectedValue(new Error('offline'))
    render(createElement(SelfhostedSettings, selfhostedProps()))
    fireEvent.click(await screen.findByText('Get'))
    expect((await screen.findByRole('alert')).textContent).toContain('not downloaded')
    expect(screen.getByText('Get')).toBeTruthy()
  })

  it('a download that the user cancelled is not a failure', async () => {
    const { cancelDownload } = mockModelsApi({ available: vi.fn().mockResolvedValue([{ id: 'base', name: 'Base', filename: 'base.bin', size: '1 MB', description: '' }]) })
    let fail = (): void => {}
    window.api.models.download = vi.fn(() => new Promise<string>((_, reject) => { fail = () => reject(new Error('Download cancelled')) }))
    cancelDownload.mockImplementation(async () => { fail(); return true })
    render(createElement(SelfhostedSettings, selfhostedProps()))
    fireEvent.click(await screen.findByText('Get'))
    fireEvent.click(await screen.findByText('Cancel'))
    await screen.findByText('Get')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('SettingsForm — settings.load() failure handling', () => {
  function mockCoreApi(overrides: { load?: ReturnType<typeof vi.fn> } = {}): void {
    const load = overrides.load ?? vi.fn().mockResolvedValue({})
    // @ts-expect-error minimal test double — only what SettingsForm touches on
    // an initial mount of the (default) General tab is provided.
    window.api = {
      settings: {
        load,
        save: vi.fn().mockResolvedValue({}),
        keyStorageAvailable: vi.fn().mockResolvedValue(true), hotkeyStatus: vi.fn().mockResolvedValue(null), onHotkeysChanged: vi.fn(() => () => {}), keyStates, onKeyStates,
        pauseHotkeys: vi.fn(),
        resumeHotkeys: vi.fn(),
        onSetTab: vi.fn().mockReturnValue(() => {})
      },
      window: {
        getVersion: vi.fn().mockResolvedValue('1.5.0'),
        minimize: vi.fn(),
        maximize: vi.fn(),
        close: vi.fn()
      },
      updater: {
        getStatus: vi.fn().mockResolvedValue({ status: 'idle', currentVersion: '1.5.0' }),
        check: vi.fn(),
        install: vi.fn(),
        onStatus: vi.fn().mockReturnValue(() => {})
      },
      parakeet: { status: vi.fn().mockResolvedValue({ runtimeInstalled: false }) }
    }
  }

  it('an open window does not put back "Hold to talk" that was switched in the tray', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['openai'], openaiApiKey: 'sk', hotkeyMode: 'toggle' }) })
    let switched: (mode: string) => void = () => {}
    Object.assign(window.api.settings, { onHotkeyMode: (cb: (mode: string) => void) => { switched = cb; return () => {} } })
    const save = window.api.settings.save as unknown as ReturnType<typeof vi.fn>
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    act(() => switched('hold'))
    fireEvent.click(screen.getByText('Providers'))
    fireEvent.change(screen.getByPlaceholderText(/comma-separated terms/), { target: { value: 'Names' } })
    await waitFor(() => expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ customVocabulary: 'Names' }), { timeout: 3000 })
    expect(save.mock.calls.every(([sent]) => sent.hotkeyMode === 'hold')).toBe(true)
  })

  it('says so when Windows will not start the app, whatever the switch says', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ launchAtStartup: true }) })
    const startsWithSystem = vi.fn().mockResolvedValue(false)
    const openStartupApps = vi.fn().mockResolvedValue(undefined)
    Object.assign(window.api.settings, { startsWithSystem, openStartupApps })
    render(createElement(SettingsForm))
    expect(await screen.findByText(/automatic start is switched off in Windows/)).toBeTruthy()
    fireEvent.click(screen.getByText('Open Windows settings'))
    expect(openStartupApps).toHaveBeenCalledTimes(1)
    startsWithSystem.mockResolvedValue(true)
    fireEvent.focus(window)
    await waitFor(() => expect(screen.queryByText(/switched off in Windows/)).toBeNull())
  })

  it('a media key that only the main process hears becomes the hotkey', async () => {
    mockCoreApi()
    let heard!: (key: string) => void
    Object.assign(window.api.settings, {
      onMediaKey: vi.fn((cb: (key: string) => void) => { heard = cb; return () => {} }),
      hotkeyStatus: vi.fn().mockResolvedValue({ dictation: { wanted: 'MediaPlayPause', active: 'MediaPlayPause', backup: 'Ctrl+Shift+Space' } })
    })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText('Hotkeys'))
    fireEvent.click(screen.getByRole('button', { name: /Dictation Hotkey/ }))
    await waitFor(() => expect(heard).toBeTypeOf('function'))
    act(() => heard('MediaPlayPause'))
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ dictationHotkey: 'MediaPlayPause' })))
    expect(screen.getByText(/Ctrl\+Shift\+Space does the same/)).toBeTruthy()
  })

  it('says that "Hold to talk" does not work with a media key, and how it works instead', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ dictationHotkey: 'MediaPlayPause', hotkeyMode: 'hold' }) })
    Object.assign(window.api.settings, { hotkeyStatus: vi.fn().mockResolvedValue({ dictation: { wanted: 'MediaPlayPause', active: 'MediaPlayPause', backup: 'Ctrl+Shift+Space' } }) })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText('Hotkeys'))
    expect(await screen.findByText(/Hold to talk does not work with a media key/)).toBeTruthy()
    expect(screen.queryByText(/Hold the hotkey while speaking/)).toBeNull()
  })

  it.each([['Yes, start it', true], ['No', false]])('asks a new user once whether to start with the computer: %s', async (answer, launchAtStartup) => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ launchAtStartup: false, startupAsked: false }) })
    render(createElement(SettingsForm))
    expect(await screen.findByText('Start Whisperio when you log in?')).toBeTruthy()
    fireEvent.click(screen.getByText(answer))
    expect(screen.queryByText('Start Whisperio when you log in?')).toBeNull()
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ launchAtStartup, startupAsked: true })))
  })

  it.each([['Remove it', ''], ['Keep it', 'Ctrl+Shift+C']])('asks once about the old hotkey of Command Mode: %s', async (answer, commandHotkey) => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ commandHotkey: 'Ctrl+Shift+C', commandHotkeyAsked: false }) })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText(answer))
    expect(screen.queryByText(/Do you use Ctrl\+Shift\+C/)).toBeNull()
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ commandHotkey, commandHotkeyAsked: true })))
  })

  it.each([['F8', false], ['Ctrl+Shift+C', true]])('does not ask about %s when asked before is %s', async (commandHotkey, commandHotkeyAsked) => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ commandHotkey, commandHotkeyAsked }) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(screen.queryByText(/Do you use Ctrl\+Shift\+C/)).toBeNull()
  })

  it('does not ask about Ctrl+Shift+C when the person has just chosen it in Hotkeys', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ commandHotkey: 'F8', commandHotkeyAsked: false }) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Command Mode Hotkey'))
    for (const key of ['Control', 'Shift', 'C']) fireEvent.keyDown(window, { key })
    for (const key of ['Control', 'Shift', 'C']) fireEvent.keyUp(window, { key })
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ commandHotkey: 'Ctrl+Shift+C', commandHotkeyAsked: true })))
  })

  it('does not ask somebody who updates', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ launchAtStartup: true, startupAsked: true }) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(screen.queryByText('Start Whisperio when you log in?')).toBeNull()
  })

  it('saving another setting does not touch a key that could not be read', async () => {
    const load = vi.fn().mockResolvedValue({ providerChain: ['openai'], openaiApiKey: '', groqApiKey: 'gsk-old', restoreClipboard: true, unreadableKeys: ['openaiApiKey'] })
    mockCoreApi({ load })
    const save = window.api.settings.save as unknown as ReturnType<typeof vi.fn>
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    expect(screen.getByRole('alert').textContent).toContain('Nothing was deleted')

    fireEvent.change(screen.getByPlaceholderText(/comma-separated terms/), { target: { value: 'Names' } })
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 3000 })
    const sent = save.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(Object.keys(sent).length).toBeGreaterThan(5)
    expect(Object.keys(sent).filter((k) => /ApiKey$|^aiServerKey$/.test(k))).toEqual([])

    // Once it can be read, it is shown again.
    load.mockResolvedValue({ providerChain: ['openai'], openaiApiKey: 'sk-old', unreadableKeys: [] })
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  describe('an own server', () => {
    const address = 'http://nas:9000/v1'
    const open = async (check: ReturnType<typeof vi.fn>, over: object = {}): Promise<void> => {
      mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['selfhosted'], openaiBaseUrl: address, ...over }) })
      const nothing = (): (() => void) => () => {}
      Object.assign(window.api, {
        server: { check, status: async () => ({ status: 'stopped', model: null, port: 8178, platform: 'win32' }), onStatusChanged: nothing },
        models: { available: async () => [], local: async () => [], onDownloadProgress: nothing }
      })
      render(createElement(SettingsForm))
      await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    }

    it('is "Ready" only after it has answered', async () => {
      let answer: (said: object) => void = () => {}
      const check = vi.fn(() => new Promise((r) => { answer = r }))
      await open(check)
      expect(await screen.findByText('Checking server')).toBeTruthy()
      expect(screen.queryByText('Ready')).toBeNull()
      expect(screen.queryByText('Get started')).toBeNull()
      expect(check).toHaveBeenCalledWith(address, '', 'http://nas:9000', '')
      await act(async () => answer({ ok: true, message: 'ok' }))
      expect(await screen.findByText('Ready')).toBeTruthy()
      expect(screen.queryByText('Try it now')).toBeNull() // it was set up long ago
    })

    it('a dead one says what to do, and is asked again when the person comes back', async () => {
      const check = vi.fn().mockResolvedValueOnce({ ok: false, message: 'No answer from nas:9000. Start the server.' }).mockResolvedValue({ ok: true, message: 'ok' })
      await open(check)
      const line = await screen.findByText('Server not ready')
      expect(line.closest('button')!.title).toContain('Start the server')
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(await screen.findByText('Ready')).toBeTruthy()
    })

    it('is not "Ready" any more soon after it stops, also while the window stays in front; a busy one still is', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const check = vi.fn().mockResolvedValueOnce({ ok: true, message: 'ok' }).mockResolvedValueOnce({ ok: false, late: true, message: 'busy' })
          .mockResolvedValueOnce({ ok: false, message: 'No answer from nas:9000.' }).mockResolvedValue({ ok: true, message: 'ok' })
        await open(check)
        await screen.findByText('Ready')
        await act(async () => { await vi.advanceTimersByTimeAsync(30_500) })
        expect(check).toHaveBeenLastCalledWith(address, '', 'http://nas:9000', '', 'alive')
        expect(screen.getByText('Ready')).toBeTruthy()
        await act(async () => { await vi.advanceTimersByTimeAsync(30_500) })
        expect(screen.getByText('Server not ready')).toBeTruthy()
        await act(async () => { await vi.advanceTimersByTimeAsync(30_500) })
        expect(check).toHaveBeenLastCalledWith(address, '', 'http://nas:9000', '', 'silent')
        expect(screen.getByText('Ready')).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('gets sound by itself once, and again only after it was gone', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const unclear = { ok: false, unclear: true, message: '?' }
        const broken = { ok: false, sentSound: true, message: 'Not ready. (error 500)' }
        let gone = false
        const check = vi.fn(async (_a: string, _k: string, _s: string, _m: string, quick?: string) =>
          gone ? { ok: false, message: 'No answer.' } : quick ? unclear : broken)
        const whole = (): number => check.mock.calls.filter((c) => !c[4]).length
        const round = (): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(30_500) })
        await open(check)
        await screen.findByText('Server not ready')
        for (let i = 0; i < 3; i++) await round()
        expect(whole()).toBe(1)
        expect(screen.getByText('Server not ready').closest('button')!.title).toContain('error 500') // what was found out stays
        gone = true
        await round()
        expect(screen.getByText('Server not ready').closest('button')!.title).toContain('No answer')
        gone = false
        for (let i = 0; i < 3; i++) await round()
        expect(whole()).toBe(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('one that has stopped or is busy in the meantime is not "Ready" any more when the person comes back', async () => {
      const check = vi.fn().mockResolvedValueOnce({ ok: true, message: 'ok' })
        .mockResolvedValueOnce({ ok: false, late: true, message: 'It may be busy.' })
        .mockResolvedValue({ ok: false, message: 'No answer from nas:9000.' })
      await open(check)
      await screen.findByText('Ready')
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(screen.getByText('Ready')).toBeTruthy() // nothing flickers while it is asked
      expect(check).toHaveBeenLastCalledWith(address, '', 'http://nas:9000', '', 'alive') // no sound each time the person comes back
      expect(await screen.findByText('No answer yet')).toBeTruthy()
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(await screen.findByText('Server not ready')).toBeTruthy()
    })

    it('an address that is being typed is not asked; leaving the field completes it, and the button asks', async () => {
      const check = vi.fn().mockResolvedValue({ ok: true, message: 'It answers.' })
      await open(check)
      await screen.findByText('Ready')
      fireEvent.click(screen.getByText('Providers'))
      if (!screen.queryByLabelText('Server URL')) fireEvent.click(screen.getByLabelText('Local Model settings'))
      const field = await screen.findByLabelText('Server URL') as HTMLInputElement
      fireEvent.change(field, { target: { value: 'localhost:9' } })
      fireEvent.change(field, { target: { value: 'localhost:9090' } })
      expect(screen.getByText('Server not checked')).toBeTruthy()
      fireEvent.blur(field)
      expect(field.value).toBe('http://localhost:9090')
      const changed = screen.getByText('Changed to http://localhost:9090')
      // Above the button it would push it away from under the mouse, and the first click would be lost.
      expect(screen.getByText('Check server').compareDocumentPosition(changed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(check).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByText('Check server'))
      expect(await screen.findByText('It answers.')).toBeTruthy()
      expect(check).toHaveBeenLastCalledWith('http://localhost:9090', '', 'http://nas:9000', '')
    })
  })

  it('a local model that was just started stays set up when another setting is changed', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['openai'], openaiBaseUrl: '' }) })
    const none = (): (() => void) => () => {}
    const model = { id: 'base', name: 'Base', filename: 'ggml-base.bin', size: '1 MB', description: '' }
    const start = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({ status: 'running', model: 'ggml-base.bin', port: 8178, platform: 'win32' })
    Object.assign(window.api, {
      models: { available: async () => [model], local: async () => [{ ...model, downloaded: true }], onDownloadProgress: none },
      server: { status: async () => ({ status: 'stopped', model: null, port: 8178, platform: 'win32' }), onStatusChanged: none, start }
    })
    const save = window.api.settings.save as unknown as ReturnType<typeof vi.fn>
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    fireEvent.click(screen.getByRole('switch', { name: 'Use Local Model' }))
    const pick = await screen.findByLabelText('Start the local server with a model') as HTMLSelectElement
    await waitFor(() => expect(pick.disabled).toBe(false))
    fireEvent.change(pick, { target: { value: 'ggml-base.bin' } })
    expect((await screen.findByRole('alert')).textContent).toContain('did not start')
    fireEvent.change(pick, { target: { value: 'ggml-base.bin' } })
    const working = { openaiBaseUrl: 'http://127.0.0.1:8178', whisperModel: 'ggml-base', providerChain: ['openai', 'selfhosted'] }
    await waitFor(() => expect(save.mock.calls.at(-1)?.[0]).toMatchObject(working))
    save.mockClear()
    fireEvent.change(screen.getByPlaceholderText(/comma-separated terms/), { target: { value: 'Names' } })
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save.mock.calls.at(-1)![0]).toMatchObject(working)
  })

  it('"Try again" saves a typed key first, and keeps it in the field when it cannot be saved', async () => {
    const load = vi.fn().mockResolvedValue({ providerChain: ['openai'], openaiApiKey: '', unreadableKeys: ['openaiApiKey'] })
    mockCoreApi({ load })
    const save = window.api.settings.save as unknown as ReturnType<typeof vi.fn>
    save.mockRejectedValue(new Error('locked'))
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    const field = screen.getByLabelText('OpenAI API Key') as HTMLInputElement
    fireEvent.change(field, { target: { value: 'sk-new' } })
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(screen.getByText(/changes not saved/)).toBeTruthy())
    expect(save.mock.calls[0][0]).toMatchObject({ openaiApiKey: 'sk-new' })
    expect(load).toHaveBeenCalledTimes(1)
    expect(field.value).toBe('sk-new')

    save.mockResolvedValue({})
    load.mockResolvedValue({ providerChain: ['openai'], openaiApiKey: 'sk-new', unreadableKeys: [] })
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(screen.queryByText('Try again')).toBeNull())
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ openaiApiKey: 'sk-new' }) // not saved the first time, so sent again
  })

  it('says that the settings file was damaged until the person confirms the new settings', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['openai'], settingsUnknown: 'damaged' }) })
    const save = window.api.settings.save as unknown as ReturnType<typeof vi.fn>
    render(createElement(SettingsForm))
    const confirm = await screen.findByText('Use these settings')
    // Above the first tab, not below it, where nobody sees it.
    expect(confirm.compareDocumentPosition(screen.getByText('Start with the computer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.queryByText('Use these settings')).toBeNull())
    expect(save.mock.calls[0][0]).not.toHaveProperty('settingsUnknown')
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ settingsUnknown: null })
  })

  it('clears the loading state and shows a retry screen when settings.load() rejects', async () => {
    mockCoreApi({ load: vi.fn().mockRejectedValue(new Error('IPC not wired yet')) })
    render(createElement(SettingsForm))

    // Never gets stuck on the infinite "Loading..." screen...
    expect(screen.getByText('Loading...')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    // ...instead lands on a distinct retry affordance.
    expect(screen.getByText('Failed to load settings.')).toBeTruthy()
    expect(screen.getByText('Retry')).toBeTruthy()
  })

  it('retry re-invokes settings.load() and proceeds to the real form on success', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('IPC not wired yet'))
      .mockResolvedValueOnce({})
    mockCoreApi({ load })
    render(createElement(SettingsForm))

    await waitFor(() => expect(screen.getByText('Failed to load settings.')).toBeTruthy())
    fireEvent.click(screen.getByText('Retry'))

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('Failed to load settings.')).toBeNull())
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
  })

  it('a fresh install says it needs setup and leads to Providers; with a key it is ready', async () => {
    mockCoreApi()
    const api = window.api as unknown as Record<string, unknown>
    api.parakeet = { status: vi.fn().mockResolvedValue({ runtimeInstalled: false }) }
    const view = render(createElement(SettingsForm))
    await screen.findByText('Get started')
    fireEvent.click(screen.getByText('Providers'))
    expect(screen.getByText('Speech to text')).toBeTruthy()
    expect(screen.getByText('Needs setup')).toBeTruthy()
    // The key field is open, not hidden behind the cog.
    expect(screen.getByLabelText('OpenAI API Key')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use Groq' }))
    expect(screen.getByLabelText('Groq API Key')).toBeTruthy()
    expect(screen.getByText('Add key')).toBeTruthy()
    view.unmount()

    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test' }) })
    render(createElement(SettingsForm))
    expect(await screen.findByText('Ready')).toBeTruthy()
    expect(screen.queryByText('Get started')).toBeNull()
  })

  it('saves a change that was made just before the window closes, and only once', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check for updates' }))
    expect(window.api.settings.save).not.toHaveBeenCalled()
    await act(async () => { window.dispatchEvent(new Event('beforeunload')); window.dispatchEvent(new Event('pagehide')) })
    expect(window.api.settings.save).toHaveBeenCalledTimes(1)
    expect(window.api.settings.save).toHaveBeenCalledWith(expect.objectContaining({ checkForUpdates: false }))
  })

  it('closing the window without a change saves nothing', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    await act(async () => { window.dispatchEvent(new Event('beforeunload')) })
    expect(window.api.settings.save).not.toHaveBeenCalled()
  })

  it('offers Sync only when it can work', async () => {
    mockCoreApi()
    const api = window.api as unknown as Record<string, unknown>
    const status = vi.fn().mockResolvedValue({ clientConfigured: false, connected: false })
    api.github = { status }
    const view = render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(status).toHaveBeenCalled()
    expect(screen.queryByText('Sync')).toBeNull()
    view.unmount()
    status.mockResolvedValue({ clientConfigured: true, connected: false })
    render(createElement(SettingsForm))
    expect(await screen.findByText('Sync')).toBeTruthy()
  })

  it('Enter in the key field checks the key, the last provider says why it stays on, the header names only usable ones', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['openai', 'groq'], groqApiKey: 'sk-test' }) })
    const api = window.api as unknown as { parakeet: unknown; settings: Record<string, unknown> }
    api.parakeet = { status: vi.fn().mockResolvedValue({ runtimeInstalled: false }) }
    const checkKey = vi.fn().mockResolvedValue({ ok: true, message: 'The key works.' })
    api.settings.checkKey = checkKey
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(screen.getByTitle('Groq')).toBeTruthy()

    fireEvent.click(screen.getByText('Providers'))
    fireEvent.click(screen.getByLabelText('Groq settings'))
    const field = screen.getByLabelText('Groq API Key')
    fireEvent.keyDown(field, { key: 'a' })
    expect(checkKey).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByText('The key works.')).toBeTruthy()
    expect(checkKey).toHaveBeenCalledWith('groq', 'sk-test')

    fireEvent.click(screen.getByRole('switch', { name: 'Use OpenAI' }))
    expect(screen.queryByText(/One provider has to stay on/)).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Use Groq' }))
    expect(screen.getByText(/One provider has to stay on/)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Use OpenAI' }))
    expect(screen.queryByText(/One provider has to stay on/)).toBeNull()
  })

  it('every switch can take keyboard focus and has a name and a description', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    const box = screen.getByRole('checkbox', { name: 'Check for updates' }) as HTMLInputElement
    box.focus()
    expect(document.activeElement).toBe(box)
    expect(document.getElementById(box.getAttribute('aria-describedby')!)?.textContent).toContain('GitHub')
    fireEvent.click(box)
    expect(box.checked).toBe(false)
  })

  it('refuses a hotkey that would block ordinary typing, and keeps listening for a better one', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    const press = (...keys: string[]): void => {
      for (const key of keys) fireEvent.keyDown(window, { key })
      for (const key of keys) fireEvent.keyUp(window, { key })
    }
    press('a')
    expect(screen.getByRole('alert').textContent).toContain('A would stop working')
    expect(window.api.settings.resumeHotkeys).not.toHaveBeenCalled()
    press('Control', 'k')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(window.api.settings.resumeHotkeys).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('K').length).toBeGreaterThan(0)
  })

  it.each([['Control', 'Shift', 'A'], ['Shift', 'Control', 'A']])('records a hotkey whatever is released first (%s)', async (...order) => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    const code: Record<string, string> = { Control: 'ControlLeft', Shift: 'ShiftLeft', A: 'KeyA' }
    for (const key of ['Control', 'Shift', 'A']) fireEvent.keyDown(window, { key, code: code[key] })
    // Once Shift is up, the browser reports the same key as "a".
    let shift = true
    for (const key of order) {
      if (key === 'Shift') shift = false
      fireEvent.keyUp(window, { key: key === 'A' && !shift ? 'a' : key, code: code[key] })
    }
    expect(window.api.settings.resumeHotkeys).toHaveBeenCalledTimes(1)
  })

  it('refuses Ctrl+C and a hotkey that is already taken by another action', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test', commandHotkey: 'Ctrl+Alt+D' }) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    const press = (...keys: string[]): void => {
      for (const key of keys) fireEvent.keyDown(window, { key })
      for (const key of keys) fireEvent.keyUp(window, { key })
    }
    press('Control', 'c')
    expect(screen.getByRole('alert').textContent).toContain('nearly every program')
    press('Control', 'Alt', 'd')
    expect(screen.getByRole('alert').textContent).toContain('already the Command Mode Hotkey')
    expect(window.api.settings.resumeHotkeys).not.toHaveBeenCalled()
  })

  it('does not say "Ready" when the hotkey belongs to another program, and shows the one that works', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test', dictationHotkey: 'Ctrl+Alt+D' }) })
    const none = { wanted: '', active: null }
    window.api.settings.hotkeyStatus = vi.fn().mockResolvedValue({ dictation: { wanted: 'Ctrl+Alt+D', active: 'Ctrl+Shift+Space' }, send: none, command: none, output: none })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText('Check hotkey'))
    expect(screen.queryByText('Ready')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Ctrl+Alt+D is used by another program. Ctrl+Shift+Space works instead.')
  })

  it('warns about a single letter saved by an older version', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test', dictationHotkey: 'A' }) })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText('Check hotkey'))
    expect(screen.getByRole('alert').textContent).toContain('A is switched off')
  })

  it('checks a key only after a click, and forgets the answer when the key changes', async () => {
    mockCoreApi()
    const checkKey = vi.fn().mockResolvedValue({ ok: true, message: 'OpenAI accepts this key.' })
    window.api.settings.checkKey = checkKey
    Object.assign(window.api, { parakeet: { status: async () => ({ available: false }), onProgress: () => () => {}, onChanged: () => () => {} } })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    const field = screen.getByLabelText('OpenAI API Key')
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'sk-new' } })
    expect(checkKey).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Check key'))
    expect(await screen.findByText('OpenAI accepts this key.')).toBeTruthy()
    expect(checkKey.mock.calls).toEqual([['openai', 'sk-new']])
    fireEvent.change(field, { target: { value: 'sk-other' } })
    expect(screen.queryByText('OpenAI accepts this key.')).toBeNull()
  })

  it('is "Ready" only when a new key is known to work, and a refused one says so', async () => {
    keyAnswers = {}
    mockCoreApi()
    const answers = [{ ok: null, message: 'OpenAI is busy.' }, { ok: false, message: 'OpenAI does not accept this key.' }, { ok: true, message: 'OpenAI accepts this key.' }]
    window.api.settings.checkKey = vi.fn(async (_p: string, key: string) => {
      const a = answers.shift()!
      if (a.ok !== null) { keyAnswers[key] = a.ok ? 'accepted' : 'refused'; tellKeyStates() }
      return a
    })
    Object.assign(window.api, { parakeet: { status: async () => ({ available: false }), onProgress: () => () => {}, onChanged: () => () => {} } })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    const field = screen.getByLabelText('OpenAI API Key')
    fireEvent.change(field, { target: { value: 's' } })
    expect(await screen.findByTitle(/It is not known yet whether OpenAI accepts the key/)).toBeTruthy()
    expect(screen.queryByText('Ready')).toBeNull()
    expect(screen.queryByText('Try it now')).toBeNull()
    // No clear answer: worth a try, but not "Ready".
    const check = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Check key' })) }
    check()
    await screen.findByText('OpenAI is busy.')
    expect(await screen.findByText('Try it now')).toBeTruthy()
    expect(screen.queryByText('Ready')).toBeNull()
    expect(field.getAttribute('aria-invalid')).toBe('false')
    check()
    expect(await screen.findByText('Key refused')).toBeTruthy()
    expect(screen.queryByText('Try it now')).toBeNull()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(field, { target: { value: 'better' } })
    await waitFor(() => expect(screen.queryByText('Key refused')).toBeNull())
    expect(screen.queryByText('Ready')).toBeNull()
    check()
    expect(await screen.findByText('Ready')).toBeTruthy()
  })

  it('a dictation that the provider refused changes the status too', async () => {
    keyAnswers = {}
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test' }) })
    render(createElement(SettingsForm))
    expect(await screen.findByText('Ready')).toBeTruthy()
    keyAnswers = { 'sk-test': 'refused' }
    act(() => tellKeyStates())
    expect(await screen.findByText('Key refused')).toBeTruthy()
    keyAnswers = {}
  })

  it.each([0, 1200])('keeps that explanation after the keys are released (held for %i ms)', async (ms) => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
    await new Promise((done) => setTimeout(done, ms))
    fireEvent.keyUp(window, { key: 'Control', code: 'ControlLeft' })
    expect(screen.getByRole('alert').textContent).toContain('Only Ctrl arrived. If you pressed another key with it')
    expect(window.api.settings.resumeHotkeys).not.toHaveBeenCalled()
  })

  it('a new hotkey is not forgotten when the window changes while it is held down', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    const before = screen.queryAllByText('F8').length
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'F8', code: 'F8', ctrlKey: true })
    await act(async () => { tellKeyStates() }) // anything from outside that draws the page again
    fireEvent.keyUp(window, { key: 'F8', code: 'F8', ctrlKey: true })
    fireEvent.keyUp(window, { key: 'Control', code: 'ControlLeft' })
    expect(screen.queryByLabelText('Change Dictation Hotkey')).toBeTruthy()
    expect(screen.getAllByText('F8').length).toBeGreaterThan(before)
    expect(window.api.settings.resumeHotkeys).toHaveBeenCalled()
  })

  it('says so when only Ctrl and Alt of a new hotkey arrive, and does not keep them', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    // No real waiting: on a busy computer the time of the test and that of the page drift apart.
    vi.useFakeTimers()
    try {
      fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
      fireEvent.keyDown(window, { key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: true })
      expect(screen.queryByRole('alert')).toBeNull()
      act(() => { vi.advanceTimersByTime(1600) })
    } finally {
      vi.useRealTimers()
    }
    expect(screen.getByRole('alert').textContent).toContain('Only Ctrl+Alt arrived')
    // The releases went to the other program as well.
    fireEvent.keyDown(window, { key: 'F9', code: 'F9' })
    fireEvent.keyUp(window, { key: 'F9', code: 'F9' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getAllByText('F9').length).toBeGreaterThan(0)
    expect(screen.queryByText('Alt')).toBeNull()
  })

  it('tells how updates are looked for, as it is set', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ checkForUpdates: false }) })
    const off = render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Updates'))
    expect(screen.getByText(/only when you ask it to/)).toBeTruthy()
    off.unmount()
    mockCoreApi({ load: vi.fn().mockResolvedValue({ checkForUpdates: true }) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Updates'))
    expect(screen.getByText(/every 4 hours/)).toBeTruthy()
  })

  it('says that there is no hotkey instead of naming one that does nothing', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test', dictationHotkey: 'Ctrl+Alt+J' }) })
    window.api.settings.hotkeyStatus = vi.fn().mockResolvedValue({ dictation: { wanted: 'Ctrl+Alt+J', active: null } })
    render(createElement(SettingsForm))
    expect(await screen.findByText('No hotkey')).toBeTruthy()
    expect(screen.queryByText('Ctrl')).toBeNull()
    expect(screen.getByText('None')).toBeTruthy()
  })

  it('an answer about a key that was changed meanwhile is not shown', async () => {
    mockCoreApi()
    let answer!: (r: { ok: boolean; message: string }) => void
    window.api.settings.checkKey = vi.fn(() => new Promise((r) => { answer = r }))
    Object.assign(window.api, { parakeet: { status: async () => ({ available: false }), onProgress: () => () => {}, onChanged: () => () => {} } })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    const field = screen.getByLabelText('OpenAI API Key')
    fireEvent.change(field, { target: { value: 'old-key' } })
    fireEvent.click(screen.getByText('Check key'))
    fireEvent.change(field, { target: { value: 'new-key' } })
    await act(async () => answer({ ok: true, message: 'OpenAI accepts this key.' }))
    expect(screen.queryByText('OpenAI accepts this key.')).toBeNull()
  })

  it('Shift pressed before Alt is not recorded as Meta (Linux)', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getByLabelText('Change Dictation Hotkey'))
    const keys = [{ key: 'Shift', code: 'ShiftLeft' }, { key: 'Meta', code: 'AltLeft' }, { key: 'K', code: 'KeyK' }]
    for (const k of keys) fireEvent.keyDown(window, k)
    for (const k of keys) fireEvent.keyUp(window, k)
    expect(screen.queryByText('Meta')).toBeNull()
    expect(screen.getAllByText('Alt').length).toBeGreaterThan(0)
  })

  it('the first steps lead to a working provider on one page', async () => {
    mockCoreApi()
    window.api.settings.checkKey = vi.fn().mockResolvedValue({ ok: true, message: 'The key works.' })
    render(createElement(SettingsForm))
    await screen.findByText('Get started')
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios.some((r) => r.checked)).toBe(false) // nothing is chosen for the user
    expect(screen.queryByLabelText('OpenAI API Key')).toBeNull()
    fireEvent.click(screen.getByLabelText(/A cloud provider/))
    fireEvent.change(screen.getByLabelText('Cloud provider'), { target: { value: 'groq' } })
    expect(screen.getByText('Your audio goes to Groq, and to nobody you did not turn on.')).toBeTruthy()
    keyAnswers = { 'gsk-new': 'accepted' }
    fireEvent.change(screen.getByLabelText('Groq API Key'), { target: { value: 'gsk-new' } })
    expect(await screen.findByText('Try it now')).toBeTruthy()
    expect(screen.queryByText('Get started')).toBeNull()
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ providerChain: ['groq'], groqApiKey: 'gsk-new' })))
  })

  it('invites to a first try also when the key is there before the first answer about keys', async () => {
    mockCoreApi()
    let answer = (): void => {}
    const late = new Promise<void>((done) => { answer = done })
    window.api.settings.keyStates = vi.fn(async (keys: Record<string, string>) => { await late; return keyStates(keys) }) as unknown as typeof window.api.settings.keyStates
    render(createElement(SettingsForm))
    await screen.findByText('Get started')
    fireEvent.click(screen.getByLabelText(/A cloud provider/))
    fireEvent.change(screen.getByLabelText('Cloud provider'), { target: { value: 'groq' } })
    keyAnswers = { 'gsk-new': 'accepted' }
    fireEvent.change(screen.getByLabelText('Groq API Key'), { target: { value: 'gsk-new' } })
    await act(async () => { answer() })
    expect(screen.getByText('Try it now')).toBeTruthy()
  })

  it.each(['MacIntel', 'Linux x86_64'])('the first steps on %s offer no model that the app cannot start', async (platform) => {
    Object.defineProperty(navigator, 'platform', { value: platform, configurable: true })
    mockCoreApi()
    render(createElement(SettingsForm))
    await screen.findByText('Get started')
    fireEvent.click(screen.getByLabelText(/A model on this computer/))
    expect(screen.queryByText('Set up the local model')).toBeNull()
    expect(screen.getByText(/Whisperio cannot start a model on this system/)).toBeTruthy()
    expect(screen.getByText('Enter its address')).toBeTruthy()
    Reflect.deleteProperty(navigator, 'platform') // the one of jsdom is back
  })

  it('the first steps with a local model lead to its settings and turn the cloud off', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await screen.findByText('Get started')
    fireEvent.click(screen.getByLabelText(/A model on this computer/))
    expect(screen.getByText('Set up the local model')).toBeTruthy()
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ providerChain: ['selfhosted'] })))
  })

  it('a backup provider with a key stays when another one is picked first', async () => {
    knownKeys.delete('xi-bad')
    keyAnswers = { 'xi-bad': 'refused' }
    mockCoreApi({ load: vi.fn().mockResolvedValue({ providerChain: ['openai', 'elevenlabs'], elevenlabsApiKey: 'xi-bad' }) })
    render(createElement(SettingsForm))
    fireEvent.change(await screen.findByLabelText('Cloud provider'), { target: { value: 'mistral' } })
    await waitFor(() => expect(window.api.settings.save).toHaveBeenLastCalledWith(expect.objectContaining({ providerChain: ['mistral', 'elevenlabs'] })))
  })

  it('the first steps show the hotkey that really works', async () => {
    mockCoreApi({ load: vi.fn().mockResolvedValue({}) })
    const none = { wanted: '', active: null }
    window.api.settings.hotkeyStatus = vi.fn().mockResolvedValue({ dictation: { wanted: 'Ctrl+Shift+Space', active: 'Ctrl+Alt+D' }, send: none, command: none, output: none })
    render(createElement(SettingsForm))
    await screen.findByText('Get started')
    await waitFor(() => expect(screen.getByText(/Put the cursor where/).textContent).toContain('CtrlAltD'))
  })

  it.each<[string, Record<string, unknown>, number]>([
    ['without a provider', { cleanupAuto: true, cleanupMode: 'full' }, 0],
    ['when it only works on request', { openaiApiKey: 'sk-test', cleanupEnabled: true, cleanupMode: 'full' }, 0],
    ['when its mode is off', { openaiApiKey: 'sk-test', cleanupAuto: true, cleanupMode: 'off' }, 0],
    ['without an AI provider', { groqApiKey: 'gsk', providerChain: ['groq'], cleanupAuto: true, cleanupMode: 'full' }, 0],
    ['when every dictation is cleaned up', { openaiApiKey: 'sk-test', cleanupAuto: true, cleanupMode: 'full' }, 1]
  ])('"AI cleanup" in the status strip %s', async (_n, settings, shown) => {
    mockCoreApi({ load: vi.fn().mockResolvedValue(settings) })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(screen.queryAllByText('AI cleanup')).toHaveLength(shown)
  })

  it('invites to a first try after the first key, not on every start', async () => {
    mockCoreApi()
    Object.assign(window.api, { parakeet: { status: async () => ({ available: false }), onProgress: () => () => {}, onChanged: () => () => {} } })
    const { unmount } = render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    expect(screen.queryByText('Try it now')).toBeNull()
    const field = screen.getByLabelText('OpenAI API Key')
    keyAnswers = { 'sk-new': 'accepted' }
    fireEvent.change(field, { target: { value: 'sk-new' } })
    expect(await screen.findByText('Try it now')).toBeTruthy()
    // Under the field, so that it does not push it away.
    expect(field.compareDocumentPosition(screen.getByText('Try it now')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByLabelText('Your first dictation').tagName).toBe('TEXTAREA')
    fireEvent.click(screen.getByText('Done'))
    expect(screen.queryByText('Try it now')).toBeNull()
    unmount()
    mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test' }) })
    render(createElement(SettingsForm))
    await screen.findByText('Ready')
    expect(screen.queryByText('Try it now')).toBeNull()
  })

  it('does not say "Saved" when an API key could not be stored', async () => {
    const listeners: ((message: string) => void)[] = [] // the footer and the hint next to the keys
    mockCoreApi()
    Object.assign(window.api.settings, {
      onSecureStorageWarning: (cb: (message: string) => void) => { listeners.push(cb); return () => {} },
      save: vi.fn(async () => { listeners.forEach((tell) => tell('not stored')) })
    })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))
    fireEvent.change(screen.getByLabelText('OpenAI API Key'), { target: { value: 'sk-new' } })
    expect(await screen.findByText(/could not be changed for good/, {}, { timeout: 3000 })).toBeTruthy()
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('does not send to Providers for a key that was refused on AI text', async () => {
    const listeners: ((message: string) => void)[] = []
    mockCoreApi({ load: vi.fn().mockResolvedValue({ cleanupEnabled: true, aiProvider: 'anthropic' }) })
    Object.assign(window.api.settings, {
      onSecureStorageWarning: (cb: (message: string) => void) => { listeners.push(cb); return () => {} },
      save: vi.fn(async () => { listeners.forEach((tell) => tell('the reason')) })
    })
    render(createElement(SettingsForm))
    fireEvent.click(await screen.findByText('AI text'))
    fireEvent.change(screen.getByLabelText('Anthropic API Key'), { target: { value: 'sk-ant-new' } })
    expect((await screen.findByText(/could not be changed for good/, {}, { timeout: 3000 })).textContent).not.toMatch(/Providers/)
    expect(screen.getByText('the reason')).toBeTruthy()
  })

  it('does not claim to be up to date before anything was checked', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Updates'))
    expect(screen.getByText('Not checked yet')).toBeTruthy()
    expect(screen.queryByText("You're up to date")).toBeNull()
  })

  it.each([[undefined, "Couldn't check right now"], ['2.0.0', 'The update did not work']])('does not claim to be up to date after an error (version %s)', async (version, text) => {
    mockCoreApi()
    window.api.updater.getStatus = vi.fn().mockResolvedValue({ status: 'error', currentVersion: '1.6.0', version })
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Updates'))
    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.queryByText("You're up to date")).toBeNull()
  })

  it('does not claim to be up to date when the newest release has no file for this system', async () => {
    mockCoreApi()
    window.api.updater.getStatus = vi.fn().mockResolvedValue({ status: 'not-available', currentVersion: '1.6.0', noFileForThisSystem: true })
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Updates'))
    expect(await screen.findByText('No newer version for Mac yet')).toBeTruthy()
    expect(screen.queryByText("You're up to date")).toBeNull()
    platform.mockRestore()
  })

  it('says that there is no microphone, without opening one', async () => {
    const getUserMedia = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { value: { enumerateDevices: async () => [{ kind: 'audiooutput', deviceId: 'x', label: 'Speaker' }], getUserMedia }, configurable: true })
    try {
      mockCoreApi({ load: vi.fn().mockResolvedValue({ openaiApiKey: 'sk-test' }) })
      render(createElement(SettingsForm))
      expect(await screen.findByText('No microphone')).toBeTruthy()
      expect(getUserMedia).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    }
  })

  it('switches the global hotkeys back on when the tab is left while recording a new one', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Hotkeys'))
    fireEvent.click(screen.getAllByText('Change')[0])
    expect(window.api.settings.pauseHotkeys).toHaveBeenCalledTimes(1)
    expect(window.api.settings.resumeHotkeys).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('General'))
    expect(window.api.settings.resumeHotkeys).toHaveBeenCalledTimes(1)
  })

  it('renders straight through to the real form when settings.load() resolves normally', async () => {
    mockCoreApi()
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    expect(screen.queryByText('Failed to load settings.')).toBeNull()
  })
})

describe('SettingsForm — Snippets section wiring (load -> edit -> auto-save)', () => {
  // Renders the whole form: ~1 s locally but past the 5 s default on a loaded CI runner (#63 run 41891768684).
  it('loads saved snippets, and an added snippet is persisted via settings.save', async () => {
    const save = vi.fn().mockResolvedValue({})
    const load = vi.fn().mockResolvedValue({ snippets: [{ trigger: 'my address', text: '221B Baker St' }] })
    // @ts-expect-error minimal test double — only what the Providers tab touches.
    window.api = {
      parakeet: { status: vi.fn().mockResolvedValue({ runtimeInstalled: false }) },
      settings: { load, save, keyStorageAvailable: vi.fn().mockResolvedValue(true), hotkeyStatus: vi.fn().mockResolvedValue(null), onHotkeysChanged: vi.fn(() => () => {}), keyStates, onKeyStates, pauseHotkeys: vi.fn(), resumeHotkeys: vi.fn(), onSetTab: vi.fn().mockReturnValue(() => {}) },
      window: { getVersion: vi.fn().mockResolvedValue('1.5.0'), minimize: vi.fn(), maximize: vi.fn(), close: vi.fn() },
      updater: {
        getStatus: vi.fn().mockResolvedValue({ status: 'idle', currentVersion: '1.5.0' }),
        check: vi.fn(),
        install: vi.fn(),
        onStatus: vi.fn().mockReturnValue(() => {})
      },
      models: {
        available: vi.fn().mockResolvedValue([]),
        local: vi.fn().mockResolvedValue([]),
        onDownloadProgress: vi.fn().mockReturnValue(() => {})
      }
    }
    render(createElement(SettingsForm))
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    fireEvent.click(screen.getByText('Providers'))

    // No key yet, so its field is already open.
    expect(screen.getByLabelText('OpenAI API Key').getAttribute('type')).toBe('password')
    expect(screen.queryByText('AI Cleanup')).toBeNull()
    // Every field and control of the three pages has a name.
    const unnamed = (): string[] => Array.from(document.querySelectorAll('button, input, select, textarea')).filter((el) => {
      const field = el as HTMLInputElement
      const own = el.tagName === 'BUTTON' ? el.textContent ?? '' : ''
      const label = Array.from(field.labels ?? []).map((l) => l.textContent).join('')
      return !/[a-z]/i.test(`${own}${label}${el.getAttribute('aria-label') ?? ''}${el.getAttribute('aria-labelledby') ?? ''}`)
    }).map((el) => el.outerHTML.slice(0, 160))
    expect(unnamed()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'AI text' }))
    expect([!!screen.getByText('AI Cleanup'), !!screen.getByText('Context-aware tone'), unnamed()]).toEqual([true, true, []])
    fireEvent.click(screen.getByRole('button', { name: 'Snippets' }))
    expect(unnamed()).toEqual([])
    expect((screen.getAllByLabelText('Snippet trigger phrase')[0] as HTMLInputElement).value).toBe('my address')

    fireEvent.change(screen.getByLabelText('New snippet trigger phrase'), { target: { value: 'sig' } })
    fireEvent.change(screen.getByLabelText('New snippet text'), { target: { value: 'Best, Ana' } })
    fireEvent.click(screen.getByText('+ Add'))

    await waitFor(
      () =>
        expect(save).toHaveBeenCalledWith(
          expect.objectContaining({
            snippets: [
              { trigger: 'my address', text: '221B Baker St' },
              { trigger: 'sig', text: 'Best, Ana' }
            ]
          })
        ),
      { timeout: 3000 }
    )
  }, 15_000)
})

describe('GeneralTab: where the text goes', () => {
  const show = (platform: string, more: object = {}): void => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform)
    const fn = vi.fn()
    render(createElement(GeneralTab, {
      launchAtStartup: false, setLaunchAtStartup: fn, checkForUpdates: false, setCheckForUpdates: fn, restoreClipboard: false, setRestoreClipboard: fn,
      lockTargetWindow: true, setLockTargetWindow: fn, dictateAlwaysSends: false, setDictateAlwaysSends: fn, livePaste: false, setLivePaste: fn, clipboardRestoreDelayMs: 500, setClipboardRestoreDelayMs: fn,
      allowUrlControl: false, setAllowUrlControl: fn, allowUrlStart: false, setAllowUrlStart: fn, s: {} as never, theme: {} as never, ...more
    }))
  }
  it('Windows: both settings are there, and Enter comes with a warning', () => {
    const setDictateAlwaysSends = vi.fn()
    show('Win32', { setDictateAlwaysSends })
    expect((screen.getByLabelText(/Paste into the window where I started/, { selector: 'input' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/Warning: a chat sends the message before you can read it/)).toBeTruthy()
    const always = screen.getByLabelText(/Always press Enter/, { selector: 'input' }) as HTMLInputElement
    expect(always.checked).toBe(false)
    fireEvent.click(always)
    expect(setDictateAlwaysSends).toHaveBeenCalledWith(true)
  })
  it('recommends the window setting while it is off', () => {
    show('Win32')
    expect(screen.queryByText(/Tip: turn this on/)).toBeNull()
    cleanup()
    show('Win32', { lockTargetWindow: false })
    expect(screen.getByText(/Tip: turn this on/)).toBeTruthy()
  })
  it.each(['MacIntel', 'Linux x86_64'])('%s: not offered, because they would do nothing', (platform) => {
    show(platform)
    expect(screen.queryByText(/Paste into the window/)).toBeNull()
    expect(screen.queryByText(/Always press Enter/)).toBeNull()
  })
})
