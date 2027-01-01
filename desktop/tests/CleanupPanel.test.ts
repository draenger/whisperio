// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createElement, type CSSProperties } from 'react'
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  CleanupPanel,
  type CleanupPanelProps,
  type CleanupMode,
  type AiProvider,
  type CleanupTemplate
} from '../src/renderer/components/settings/CleanupPanel'
import { darkTheme } from '../src/renderer/theme'
import { isOnDeviceBaseUrl, isPrivateBaseUrl, runsOnDevice } from '../src/shared/onDevice'

/**
 * PACZKA A-UI: renderer coverage for the "AI Cleanup" settings panel.
 *
 * No JSX here (plain createElement calls) — matches tests/ThemeContext.test.ts:
 * vitest's default esbuild transform for this repo's *.test.ts files doesn't
 * have the React JSX runtime wired up.
 *
 * src/renderer/**\/*.tsx is excluded from the coverage gate (vitest.config.ts —
 * React UI components are exercised by manual/smoke testing, not the coverage
 * threshold), but the pure `isOnDeviceBaseUrl` classifier is real, isolatable
 * logic, so it gets direct unit coverage below in addition to the render tests.
 */

// Minimal stand-in for makeStyles(theme)'s output — CleanupPanel only reads
// these six keys (see its local SettingsStyles type), so this fake only
// needs to be *structurally* wide enough to satisfy that, not a full replica.
const FAKE_STYLES: Record<'card' | 'cardTitle' | 'label' | 'input' | 'select' | 'hint' | 'textarea', CSSProperties> = {
  card: {},
  cardTitle: {},
  label: {},
  input: {},
  select: {},
  hint: {},
  textarea: {}
}

function makeProps(overrides: Partial<CleanupPanelProps> = {}): CleanupPanelProps {
  return {
    cleanupEnabled: false,
    setCleanupEnabled: vi.fn(),
    cleanupMode: 'light' as CleanupMode,
    setCleanupMode: vi.fn(),
    cleanupAuto: false,
    setCleanupAuto: vi.fn(),
    cleanupTemplates: [],
    setCleanupTemplates: vi.fn(),
    aiProvider: 'openai' as AiProvider,
    setAiProvider: vi.fn(),
    aiBaseUrl: '',
    openaiApiKey: '',
    aiServerKey: '',
    aiServerKeyServer: '',
    setAiServerKey: vi.fn(),
    setAiBaseUrl: vi.fn(),
    aiModel: '',
    setAiModel: vi.fn(),
    anthropicApiKey: '',
    setAnthropicApiKey: vi.fn(),
    replicateApiKey: '',
    setReplicateApiKey: vi.fn(),
    s: FAKE_STYLES,
    theme: darkTheme,
    ...overrides
  }
}

afterEach(() => cleanup())

describe('isOnDeviceBaseUrl', () => {
  it('is only true for this computer', () => {
    expect(isOnDeviceBaseUrl('http://127.0.0.1:11434')).toBe(true)
    expect(isOnDeviceBaseUrl('127.0.0.1:11434')).toBe(true) // bare host:port, no scheme
    expect(isOnDeviceBaseUrl('localhost:8080')).toBe(true)
    for (const elsewhere of ['http://10.0.0.5:9000', 'http://192.168.1.20', 'http://172.20.0.4', 'http://my-mac.local:11434']) {
      expect(isOnDeviceBaseUrl(elsewhere)).toBe(false)
      expect(isPrivateBaseUrl(elsewhere)).toBe(true) // still somebody's own server: free-text model name
    }
  })

  it('decides per provider, by where its server is', () => {
    expect(runsOnDevice('selfhosted', { openaiBaseUrl: 'http://127.0.0.1:8178/v1' })).toBe(true)
    expect(runsOnDevice('selfhosted', { openaiBaseUrl: 'http://192.168.1.20:8080/v1' })).toBe(false)
    expect(runsOnDevice('selfhosted', {})).toBe(false)
    expect(runsOnDevice('local', { aiBaseUrl: 'localhost:11434' })).toBe(true)
    expect(runsOnDevice('parakeet', {})).toBe(true)
    expect(runsOnDevice('openai', { openaiBaseUrl: 'http://127.0.0.1:8178/v1' })).toBe(false)
  })

  it('treats hosted cloud APIs as not on-device', () => {
    expect(isOnDeviceBaseUrl('https://api.openai.com')).toBe(false)
    expect(isOnDeviceBaseUrl('https://api.anthropic.com')).toBe(false)
    expect(isPrivateBaseUrl('https://172.32.0.4')).toBe(false) // just outside 172.16-31 private range
  })

  it('fails soft (false, never throws) on empty or malformed input', () => {
    expect(isOnDeviceBaseUrl('')).toBe(false)
    expect(isOnDeviceBaseUrl('   ')).toBe(false)
    expect(() => isOnDeviceBaseUrl('not a url at all :::')).not.toThrow()
    expect(isOnDeviceBaseUrl('not a url at all :::')).toBe(false)
  })
})

describe('CleanupPanel', () => {
  it('renders the master toggle and hides mode/provider fields while disabled', () => {
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: false })))
    expect(screen.getByText('Enable AI cleanup')).toBeTruthy()
    expect(screen.queryByText('Clean up automatically after dictation')).toBeNull()
    expect(screen.queryByText('Cleanup level')).toBeNull()
    expect(screen.queryByText('AI Provider')).toBeNull()
    // Fail-soft hint is always visible, enabled or not.
    expect(screen.getByText(/your words are pasted as they were heard/i)).toBeTruthy()
  })

  it('emits a change when the master toggle is clicked', () => {
    const setCleanupEnabled = vi.fn()
    const { container } = render(createElement(CleanupPanel, makeProps({ cleanupEnabled: false, setCleanupEnabled })))
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(checkbox).toBeTruthy()
    fireEvent.click(checkbox)
    expect(setCleanupEnabled).toHaveBeenCalledWith(true)
  })

  it('shows the mode Segmented + provider fields once enabled, and switching modes emits a change', () => {
    const setCleanupMode = vi.fn()
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupMode: 'light', setCleanupMode })))
    expect(screen.getByText('Cleanup level')).toBeTruthy()
    expect(screen.getByText('AI Provider')).toBeTruthy()

    fireEvent.click(screen.getByText('Full'))
    expect(setCleanupMode).toHaveBeenCalledWith('full')
  })

  it('renders the auto-cleanup toggle (default OFF) once enabled, and emits a change when clicked', () => {
    const setCleanupAuto = vi.fn()
    const { container } = render(
      createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupAuto: false, setCleanupAuto }))
    )
    expect(screen.getByText('Clean up automatically after dictation')).toBeTruthy()

    const checkboxes = container.querySelectorAll('input[type="checkbox"]')
    // First checkbox is "Enable AI cleanup", second is the auto toggle.
    fireEvent.click(checkboxes[1])
    expect(setCleanupAuto).toHaveBeenCalledWith(true)
  })

  it('does not crash when cleanupAuto/setCleanupAuto are omitted (pre-wiring callers)', () => {
    const props = makeProps({ cleanupEnabled: true })
    delete (props as Partial<CleanupPanelProps>).cleanupAuto
    delete (props as Partial<CleanupPanelProps>).setCleanupAuto
    expect(() => render(createElement(CleanupPanel, props))).not.toThrow()
    // Defaults to unchecked (false) when the prop isn't supplied.
    expect(screen.getByText('Clean up automatically after dictation')).toBeTruthy()
  })

  it('shows the Anthropic API key field only when aiProvider is anthropic', () => {
    const { rerender } = render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai' })))
    expect(screen.queryByText('Anthropic API Key')).toBeNull()

    rerender(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'anthropic' })))
    expect(screen.getByText('Anthropic API Key')).toBeTruthy()
  })

  it('says where the OpenAI key comes from, and leads there when there is none', () => {
    const onOpenProviders = vi.fn()
    const { rerender } = render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai', openaiApiKey: '', onOpenProviders })))
    fireEvent.click(screen.getByText('Open Providers'))
    expect(onOpenProviders).toHaveBeenCalledTimes(1)
    rerender(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai', openaiApiKey: 'sk-1' })))
    expect(screen.getByText('Uses your OpenAI key from Providers.')).toBeTruthy()
    expect(screen.queryByText('Open Providers')).toBeNull()
  })

  it('lists Replicate alongside OpenAI/Anthropic/Local in the provider select', () => {
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true })))
    expect(screen.getByText('Replicate (cloud)')).toBeTruthy()
  })

  it('shows the Replicate API key field only when aiProvider is replicate', () => {
    const { rerender } = render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai' })))
    expect(screen.queryByText('Replicate API Key')).toBeNull()

    rerender(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'replicate' })))
    expect(screen.getByText('Replicate API Key')).toBeTruthy()
  })

  it('emits a change when the Replicate API key field is edited', () => {
    const setReplicateApiKey = vi.fn()
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'replicate', setReplicateApiKey })))
    fireEvent.change(screen.getByPlaceholderText('r8_...'), { target: { value: 'r8_secret' } })
    expect(setReplicateApiKey).toHaveBeenCalledWith('r8_secret')
  })

  it('renders the model picker as a dropdown for a hosted provider', () => {
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai' })))
    expect(screen.getByTestId('model-select')).toBeTruthy()
  })

  it('renders the model picker as free text for the local provider', () => {
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'local' })))
    expect(screen.getByTestId('model-freetext')).toBeTruthy()
    expect(screen.queryByTestId('model-select')).toBeNull()
  })

  it.each([['openai', '', false], ['anthropic', '', false], ['local', '', true], ['openai', 'https://gateway.example.com', true]] as const)(
    'asks for a server address only where it is used: %s "%s"', (aiProvider, aiBaseUrl, shown) => {
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider, aiBaseUrl })))
      expect(!!screen.queryByLabelText('Server address')).toBe(shown)
    })

  it('asks which key another server gets, with the name of the server', () => {
    const setAiServerKey = vi.fn()
    const props = { cleanupEnabled: true, aiProvider: 'openai', aiBaseUrl: 'https://proxy.example.com/v1', openaiApiKey: 'sk-openai', setAiServerKey } as const
    const { rerender } = render(createElement(CleanupPanel, makeProps(props)))
    expect(screen.getByRole('alert').textContent).toContain('Nothing is sent to proxy.example.com until you choose')
    fireEvent.click(screen.getByText('Use this key also for proxy.example.com'))
    fireEvent.click(screen.getByText('Use it without a key'))
    expect(setAiServerKey.mock.calls).toEqual([['sk-openai'], ['']])
    const field = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('AI server Server key (optional)')
    rerender(createElement(CleanupPanel, makeProps({ ...props, aiServerKey: 'own', aiServerKeyServer: 'https://proxy.example.com' })))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(field().value).toBe('own')
    // Another address: the key stays where it belongs, and the question is back.
    rerender(createElement(CleanupPanel, makeProps({ ...props, aiBaseUrl: 'https://other.example.com', aiServerKey: 'own', aiServerKeyServer: 'https://proxy.example.com' })))
    expect(field().value).toBe('')
    expect(screen.getByText('The saved key is for proxy.example.com and is not sent here.')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('other.example.com')
  })

  it.each([['openai', ''], ['openai', 'https://api.openai.com/v1'], ['anthropic', 'https://proxy.example.com'], ['local', 'http://127.0.0.1:11434']] as const)(
    'has nothing to ask for %s with "%s"', (aiProvider, aiBaseUrl) => {
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider, aiBaseUrl, openaiApiKey: 'sk-openai' })))
      expect(screen.queryByRole('alert')).toBeNull()
    })

  it('renders the model picker as free text when aiBaseUrl is on-device, even for a hosted provider', () => {
    render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiProvider: 'openai', aiBaseUrl: 'http://127.0.0.1:11434' })))
    expect(screen.getByTestId('model-freetext')).toBeTruthy()
    expect(screen.queryByTestId('model-select')).toBeNull()
  })

  it('shows the on-device badge for a loopback base URL and hides it for a cloud host', () => {
    const { rerender } = render(
      createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiBaseUrl: 'http://127.0.0.1:11434' }))
    )
    expect(screen.getByTestId('ondevice-badge')).toBeTruthy()

    rerender(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, aiBaseUrl: 'https://api.openai.com' })))
    expect(screen.queryByTestId('ondevice-badge')).toBeNull()
  })

  describe('cleanup templates editor', () => {
    const templates: CleanupTemplate[] = [
      { id: 'email', name: 'Email', prompt: 'Reformat as an email.' }
    ]

    it('starts closed and says what is inside', () => {
      const { container } = render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupTemplates: templates })))
      const folds = [...container.querySelectorAll('details')]
      expect(folds.map((f) => f.open)).toEqual([false, false, false]) // the list, the instruction in it, and the summaries
      expect(folds[0].querySelector('summary')!.textContent).toContain('Email')
    })

    it('renders existing templates and edits emit through setCleanupTemplates', () => {
      const setCleanupTemplates = vi.fn()
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupTemplates: templates, setCleanupTemplates })))

      const nameInput = screen.getByPlaceholderText('Style name (e.g. Email)') as HTMLInputElement
      expect(nameInput.value).toBe('Email')

      fireEvent.change(nameInput, { target: { value: 'Work email' } })
      expect(setCleanupTemplates).toHaveBeenCalledWith([{ id: 'email', name: 'Work email', prompt: 'Reformat as an email.' }])
    })

    it('adds a blank template when "+ Add style" is clicked', () => {
      const setCleanupTemplates = vi.fn()
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupTemplates: [], setCleanupTemplates })))

      fireEvent.click(screen.getByText('+ Add style'))
      expect(setCleanupTemplates).toHaveBeenCalledTimes(1)
      const added = setCleanupTemplates.mock.calls[0][0]
      expect(added).toHaveLength(1)
      expect(added[0]).toMatchObject({ name: '', prompt: '' })
      expect(typeof added[0].id).toBe('string')
      expect(added[0].id.length).toBeGreaterThan(0)
    })

    it('removes a template when its Remove button is clicked', () => {
      const setCleanupTemplates = vi.fn()
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupTemplates: templates, setCleanupTemplates })))

      fireEvent.click(screen.getByTitle('Remove "Email"'))
      expect(setCleanupTemplates).toHaveBeenCalledWith([])
    })

    it('offers the ready-made ones that are not on the list, and adds them only on a click', () => {
      const setCleanupTemplates = vi.fn()
      render(createElement(CleanupPanel, makeProps({ cleanupEnabled: true, cleanupTemplates: templates, setCleanupTemplates })))
      expect(screen.queryByText('+ Email')).toBeNull()
      expect(setCleanupTemplates).not.toHaveBeenCalled()
      fireEvent.click(screen.getByText('+ Summary'))
      expect(setCleanupTemplates).toHaveBeenCalledWith([templates[0], expect.objectContaining({ id: 'summary' })])
    })

    it('writes a style from a description, says who gets it, and keeps what the user typed meanwhile', async () => {
      let answer = (_: unknown): void => {}
      const writeTemplate = vi.fn(() => new Promise((done) => { answer = done }))
      // @ts-expect-error only what this editor calls
      window.api = { settings: { writeTemplate, keyStorageAvailable: async () => true } }
      const setCleanupTemplates = vi.fn()
      const props = makeProps({ cleanupEnabled: true, aiProvider: 'anthropic', cleanupTemplates: templates, setCleanupTemplates })
      const { rerender } = render(createElement(CleanupPanel, props))
      expect(screen.getByText(/Only this description goes to Anthropic\./)).toBeTruthy()
      expect((screen.getByText('Write it with AI') as HTMLButtonElement).disabled).toBe(true)
      const box = screen.getByLabelText('Describe your own style') as HTMLTextAreaElement
      fireEvent.change(box, { target: { value: 'a haiku' } })
      fireEvent.click(screen.getByText('Write it with AI'))
      expect(writeTemplate).toHaveBeenCalledWith('a haiku', 'Anthropic')
      const edited = [{ ...templates[0], name: 'Renamed' }]
      rerender(createElement(CleanupPanel, { ...props, cleanupTemplates: edited }))
      answer({ ok: true, prompt: 'Turn it into a haiku.' })
      await waitFor(() => expect(setCleanupTemplates).toHaveBeenCalledWith([edited[0], expect.objectContaining({ prompt: 'Turn it into a haiku.' })]))
      expect(box.value).toBe('')

      fireEvent.change(box, { target: { value: 'a poem' } })
      fireEvent.click(screen.getByText('Write it with AI'))
      answer({ ok: false, message: 'Anthropic did not write an instruction.' })
      await screen.findByText(/Anthropic did not write/)
      expect(box.value).toBe('a poem') // nothing typed is lost
    })

    it('does not crash when cleanupTemplates/setCleanupTemplates are omitted (pre-wiring callers)', () => {
      const props = makeProps({ cleanupEnabled: true })
      delete (props as Partial<CleanupPanelProps>).cleanupTemplates
      delete (props as Partial<CleanupPanelProps>).setCleanupTemplates
      expect(() => render(createElement(CleanupPanel, props))).not.toThrow()
      expect(screen.getByText('+ Add style')).toBeTruthy()
    })
  })
})
