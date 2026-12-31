import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { useTheme } from '../../ThemeContext'
import { TitleBar } from '../common/TitleBar'
import { type Theme, tint } from '../../theme'
import { RecordingsView } from '../recordings/RecordingsPanel'
import { type CleanupMode, type AiProvider, type CleanupTemplate } from './CleanupPanel'
import { type ToneProfileId } from './ContextTonePanel'
import { type SnippetEntry } from './SnippetsPanel'
import { UsagePanel } from './UsagePanel'
import { PrivacyPanel } from './PrivacyPanel'
import { isSetUp } from './setupState'
import { isSafeHotkey } from '../../../shared/hotkey'
import { makeStyles } from './styles'
import { Keycaps, ToggleRow, SectionHeader } from './controls'
import { StatusHeader } from './StatusHeader'
import { useUpdater, UpdateBanner, UpdatesTab } from './UpdatesTab'
import { RecentErrorsPanel } from './RecentErrorsPanel'
import { GetStartedCard, GeneralTab } from './GeneralTab'
import { ProvidersTab } from './ProvidersTab'

type TabId = 'general' | 'providers' | 'audio' | 'hotkeys' | 'sync' | 'recordings' | 'privacy' | 'usage' | 'updates'

type NavGroup = {
  label: string
  tabs: { id: TabId; label: string }[]
}

const TAB_ICONS: Record<string, string> = {
  general: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  providers: 'M12 2 2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  audio: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
  hotkeys: 'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M9 13h6M18 13h.01',
  sync: 'M21 2v6h-6M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6M21 12a9 9 0 0 1-15 6.7L3 16',
  recordings: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 7v5l3 2',
  privacy: 'M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5l-8-3zM9 12l2 2 4-4',
  usage: 'M3 3v18h18M7 15l4-6 3 3 5-8',
  updates: 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6'
}

function NavIcon({ d, size = 16 }: { d: string; size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  )
}

interface MediaDeviceOption {
  deviceId: string
  label: string
}

/* ─── Status header strip (under the title bar) ─── */

/*
 * AI Cleanup settings keys — owned by the parallel "A-core" package
 * (settingsManager.ts DEFAULT_SETTINGS / preload's AppSettings). Declared
 * locally here so this file typechecks independently of merge order between
 * packages: `settings.load()`'s declared return type (preload's AppSettings)
 * doesn't include these fields yet, so reads are cast through
 * `SettingsWithCleanup` below. Once preload's AppSettings natively includes
 * them this cast becomes a no-op and can be deleted.
 */
interface CleanupSettings {
  cleanupEnabled: boolean
  cleanupMode: CleanupMode
  aiProvider: AiProvider
  aiBaseUrl: string
  aiModel: string
  anthropicApiKey: string
}
/*
 * Cloud STT+ (v1.6) provider keys — same "declared locally, cast through"
 * situation as CleanupSettings above: preload's AppSettings doesn't know
 * about the Groq/Deepgram/AssemblyAI/Mistral providers yet.
 */
interface ProviderKeySettings {
  groqApiKey: string
  sttGroqModel: string
  deepgramApiKey: string
  sttDeepgramModel: string
  assemblyaiApiKey: string
  sttAssemblyaiModel: string
  mistralApiKey: string
  sttMistralModel: string
}
type SettingsWithCleanup = Awaited<ReturnType<Window['api']['settings']['load']>> &
  Partial<CleanupSettings> &
  Partial<ProviderKeySettings>

export function SettingsForm(): ReactElement {
  const { theme } = useTheme()

  // --- State ---
  const navGroups: NavGroup[] = [
    {
      label: 'Basics',
      tabs: [
        { id: 'general', label: 'General' },
        { id: 'providers', label: 'Providers' },
        { id: 'audio', label: 'Audio' },
        { id: 'hotkeys', label: 'Hotkeys' }
      ]
    },
    {
      label: 'Library',
      tabs: [
        { id: 'sync', label: 'Sync' },
        { id: 'recordings', label: 'Recordings' },
        { id: 'privacy', label: 'Privacy' }
      ]
    },
    {
      label: 'System',
      tabs: [
        { id: 'usage', label: 'Usage' },
        { id: 'updates', label: 'Updates' }
      ]
    }
  ]
  const validTabs: TabId[] = navGroups.flatMap((group) => group.tabs.map((tab) => tab.id))
  const initialTab = ((): TabId => {
    const h = window.location.hash.replace('#', '') as TabId
    return validTabs.includes(h) ? h : 'general'
  })()
  const [activeTab, setActiveTab] = useState<TabId>(initialTab)
  const [loading, setLoading] = useState(true)
  // Set only if settings.load() rejects — without this, a rejection left the
  // window stuck on "Loading..." forever (setLoading(false) never ran because
  // it lived inside the .then()). See the retry screen below the loading guard.
  const [loadError, setLoadError] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const updater = useUpdater()

  // Show the real app version in the badge (from main process)
  useEffect(() => {
    window.api.window.getVersion().then(setAppVersion).catch(() => {})
  }, [])

  // Allow the tray / main process to switch tabs on an already-open window
  useEffect(() => {
    const off = window.api.settings.onSetTab((tab) => {
      if (validTabs.includes(tab as TabId)) setActiveTab(tab as TabId)
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // General
  const [launchAtStartup, setLaunchAtStartup] = useState(true)
  const [checkForUpdates, setCheckForUpdates] = useState(true)
  const [allowUrlControl, setAllowUrlControl] = useState(false)
  const [allowUrlStart, setAllowUrlStart] = useState(false)

  // Providers
  const [sttProvider, setSttProvider] = useState('openai')
  const [providerChain, setProviderChain] = useState<string[]>(['openai'])
  const [apiKey, setApiKey] = useState('')
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('')
  const [whisperModel, setWhisperModel] = useState('')
  const [elevenlabsApiKey, setElevenlabsApiKey] = useState('')
  // STT+ (v1.5): shared with the AI Cleanup Replicate provider below — one
  // key, both uses (see settingsManager.ts's `replicateApiKey` doc comment).
  const [replicateApiKey, setReplicateApiKey] = useState('')
  const [sttReplicateModel, setSttReplicateModel] = useState('')
  // Cloud STT+ (v1.6): Groq/Deepgram/AssemblyAI/Mistral BYO-key providers —
  // mirrors the mobile app's provider chain. Model fields are currently
  // unexposed in the UI (each client falls back to a sensible default model
  // when left blank — see src/main/llm/{groq,deepgram,assembly,mistral}.ts).
  const [groqApiKey, setGroqApiKey] = useState('')
  const [deepgramApiKey, setDeepgramApiKey] = useState('')
  const [assemblyaiApiKey, setAssemblyaiApiKey] = useState('')
  const [mistralApiKey, setMistralApiKey] = useState('')
  const [sttApiKey, setSttApiKey] = useState('')
  const [transcriptionLanguage, setTranscriptionLanguage] = useState('auto')
  const [prompt, setPrompt] = useState('')
  const [vocabulary, setVocabulary] = useState('')
  const [removedDefaultVocabulary, setRemovedDefaultVocabulary] = useState<string[]>([])
  const [aiPostProcessing, setAiPostProcessing] = useState(false)

  // AI Cleanup (supersedes the old aiPostProcessing toggle in the UI — see CleanupPanel)
  const [cleanupEnabled, setCleanupEnabled] = useState(false)
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>('light')
  // ROUGH-FIRST UX (v1.4 PR2): default OFF (raw transcript pastes instantly);
  // see CleanupPanel's cleanupAuto prop doc.
  const [cleanupAuto, setCleanupAuto] = useState(false)
  // Seeded from settings.load()'s settings.cleanupTemplates below — NOT from
  // settingsManager's DEFAULT_CLEANUP_TEMPLATES, which main already seeds on
  // disk for a fresh install; this just mirrors whatever's actually saved.
  const [cleanupTemplates, setCleanupTemplates] = useState<CleanupTemplate[]>([])
  const [aiProvider, setAiProvider] = useState<AiProvider>('openai')
  const [aiBaseUrl, setAiBaseUrl] = useState('')
  const [aiModel, setAiModel] = useState('')
  const [anthropicApiKey, setAnthropicApiKey] = useState('')

  // Context-aware tone (v1.5 Work Item B)
  const [contextAwareTone, setContextAwareTone] = useState(false)
  const [toneMap, setToneMap] = useState<Record<string, ToneProfileId>>({})
  const [windowTitlePermissionEnabled, setWindowTitlePermissionEnabled] = useState(false)
  // Snippets (Wispr-Flow parity)
  const [snippets, setSnippets] = useState<SnippetEntry[]>([])

  // Audio
  const [inputDeviceId, setInputDeviceId] = useState('')
  const [outputDeviceId, setOutputDeviceId] = useState('')
  const [saveRecordings, setSaveRecordings] = useState(true)
  const [silenceGate, setSilenceGate] = useState(false)
  const [silenceGateThresholdDbfs, setSilenceGateThresholdDbfs] = useState(-50)
  const [trimSilence, setTrimSilence] = useState(false)
  const [restoreClipboard, setRestoreClipboard] = useState(false)
  const [clipboardRestoreDelayMs, setClipboardRestoreDelayMs] = useState(700)
  const [inputDevices, setInputDevices] = useState<MediaDeviceOption[]>([])

  // Hotkeys
  const [dictationHotkey, setDictationHotkey] = useState('')
  const [dictateAndSendHotkey, setDictateAndSendHotkey] = useState('')
  const [commandHotkey, setCommandHotkey] = useState('')
  const [hotkeyMode, setHotkeyMode] = useState<'toggle' | 'hold'>('toggle')
  const [outputRecordingHotkey, setOutputRecordingHotkey] = useState('')

  // --- Load settings ---
  // Pulled out to a stable callback (rather than inline in the effect) so the
  // retry button in the loadError screen below can re-run the exact same load.
  const loadSettings = useCallback((): Promise<void> => {
    setLoadError(false)
    return window.api.settings.load().then((loaded) => {
      const settings = loaded as SettingsWithCleanup
      setSttProvider(settings.sttProvider ?? 'openai')
      setProviderChain(settings.providerChain ?? [settings.sttProvider ?? 'openai'])
      setApiKey(settings.openaiApiKey ?? '')
      setOpenaiBaseUrl(settings.openaiBaseUrl ?? '')
      setWhisperModel(settings.whisperModel ?? '')
      setElevenlabsApiKey(settings.elevenlabsApiKey ?? '')
      setReplicateApiKey(settings.replicateApiKey ?? '')
      setSttReplicateModel(settings.sttReplicateModel ?? '')
      setGroqApiKey(settings.groqApiKey ?? '')
      setDeepgramApiKey(settings.deepgramApiKey ?? '')
      setAssemblyaiApiKey(settings.assemblyaiApiKey ?? '')
      setMistralApiKey(settings.mistralApiKey ?? '')
      setSttApiKey(settings.sttApiKey ?? '')
      setTranscriptionLanguage(settings.transcriptionLanguage ?? 'auto')
      setPrompt(settings.transcriptionPrompt ?? '')
      setVocabulary(settings.customVocabulary ?? '')
      setRemovedDefaultVocabulary(settings.removedDefaultVocabulary ?? [])
      setAiPostProcessing(settings.aiPostProcessing ?? false)
      setLaunchAtStartup(settings.launchAtStartup ?? true)
      setAllowUrlControl(settings.allowUrlControl === true)
      setAllowUrlStart(settings.allowUrlStart === true)
      setCheckForUpdates(settings.checkForUpdates ?? true)
      setDictationHotkey(settings.dictationHotkey ?? '')
      setDictateAndSendHotkey(settings.dictateAndSendHotkey ?? '')
      setCommandHotkey(settings.commandHotkey ?? '')
      setHotkeyMode(settings.hotkeyMode === 'hold' ? 'hold' : 'toggle')
      setInputDeviceId(settings.inputDeviceId ?? '')
      setOutputDeviceId(settings.outputDeviceId ?? '')
      setSaveRecordings(settings.saveRecordings ?? true)
      setSilenceGate(settings.silenceGate ?? false)
      setSilenceGateThresholdDbfs(settings.silenceGateThresholdDbfs ?? -50)
      setTrimSilence(settings.trimSilence ?? false)
      setRestoreClipboard(settings.restoreClipboard ?? false)
      setClipboardRestoreDelayMs(settings.clipboardRestoreDelayMs ?? 700)
      setOutputRecordingHotkey(settings.outputRecordingHotkey ?? '')
      setCleanupEnabled(settings.cleanupEnabled ?? false)
      setCleanupMode(settings.cleanupMode ?? 'light')
      setCleanupAuto(settings.cleanupAuto ?? false)
      setCleanupTemplates(settings.cleanupTemplates ?? [])
      setAiProvider(settings.aiProvider ?? 'openai')
      setAiBaseUrl(settings.aiBaseUrl ?? '')
      setAiModel(settings.aiModel ?? '')
      setAnthropicApiKey(settings.anthropicApiKey ?? '')
      setContextAwareTone(settings.contextAwareTone ?? false)
      setToneMap(settings.toneMap ?? {})
      setWindowTitlePermissionEnabled(settings.windowTitlePermissionEnabled ?? false)
      setSnippets(Array.isArray(settings.snippets) ? settings.snippets : [])
      setLoading(false)
    }).catch((err) => {
      // Fail soft: without this, a rejection here left the window stuck on
      // "Loading..." forever since setLoading(false) previously only lived
      // inside the .then(). The already-seeded useState defaults above stand
      // in as the fallback state; the loadError screen offers a retry.
      console.error('[SettingsForm] failed to load settings:', err)
      setLoadError(true)
      setLoading(false)
    })
  }, [])

  useEffect(() => {
    loadSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // --- Device names. Reading them never opens the microphone. ---
  const [deviceNamesHidden, setDeviceNamesHidden] = useState(false)
  const [noMicrophone, setNoMicrophone] = useState(false)
  const loadDevices = useCallback(async (): Promise<void> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      setInputDevices(
        devices
          .filter((d) => d.kind === 'audioinput' && d.deviceId)
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
      )
      setNoMicrophone(!devices.some((d) => d.kind === 'audioinput'))
      setDeviceNamesHidden(devices.some((d) => d.kind === 'audioinput' && !d.label))
    } catch {
      // No device list: "System Default" still works.
    }
  }, [])
  useEffect(() => {
    void loadDevices()
    const media = navigator.mediaDevices
    media?.addEventListener?.('devicechange', loadDevices)
    return () => media?.removeEventListener?.('devicechange', loadDevices)
  }, [loadDevices])
  const showDeviceNames = useCallback(async () => {
    await window.api.settings.askMicrophoneAccess()
    await loadDevices()
  }, [loadDevices])

  // --- Save ---
  const handleSave = useCallback(async () => {
    // Built as a plain `const` (not passed inline) so the AI Cleanup fields —
    // not yet on preload's AppSettings type, see SettingsWithCleanup above —
    // don't trip TS's excess-property check the way an inline object literal
    // argument would. Once AppSettings includes them this is just a normal payload.
    const payload = {
      sttProvider: providerChain[0] as 'openai' | 'elevenlabs' || 'openai',
      providerChain,
      openaiApiKey: apiKey,
      openaiBaseUrl,
      whisperModel,
      elevenlabsApiKey,
      replicateApiKey,
      sttReplicateModel,
      groqApiKey,
      deepgramApiKey,
      assemblyaiApiKey,
      mistralApiKey,
      sttApiKey,
      transcriptionLanguage,
      transcriptionPrompt: prompt,
      customVocabulary: vocabulary,
      removedDefaultVocabulary,
      aiPostProcessing,
      launchAtStartup,
      allowUrlControl,
      allowUrlStart,
      checkForUpdates,
      dictationHotkey,
      dictateAndSendHotkey,
      commandHotkey,
      hotkeyMode,
      inputDeviceId,
      outputDeviceId,
      saveRecordings,
      silenceGate,
      silenceGateThresholdDbfs,
      trimSilence,
      restoreClipboard,
      clipboardRestoreDelayMs,
      outputRecordingHotkey,
      fallbackEnabled: providerChain.length > 1,
      cleanupEnabled,
      cleanupMode,
      cleanupAuto,
      cleanupTemplates,
      aiProvider,
      aiBaseUrl,
      aiModel,
      anthropicApiKey,
      contextAwareTone,
      toneMap,
      windowTitlePermissionEnabled,
      snippets
    }
    // Main refuses to write while settings.json is locked/unreadable: surface it
    // (inline footer error) instead of an unhandled rejection + false "Saved".
    const ok = await window.api.settings.save(
      // `aiProvider` widens ahead of preload's AppSettings type: preload's
      // `aiProvider` is still 'openai'|'anthropic'|'local' while both
      // settingsManager.ts's AiProvider and CleanupPanel's UI-facing
      // AiProvider now include 'replicate' (v1.5 PACZKA UI + LLM+ cleanup).
      // Safe because settingsManager.save() persists whatever string it's
      // given (no runtime validation against the TS union) — the cast can
      // be dropped once preload's AppSettings.aiProvider catches up (out of
      // scope for this package: preload/index.d.ts isn't in its file list).
      payload as unknown as Parameters<Window['api']['settings']['save']>[0]
    ).then(() => true, () => false)
    setSaveError(!ok)
    if (!ok) return
    setSaved(true)
    // Saved pulse duration per docs/design/wz-shell-excerpts.jsx's auto-save
    // affordance contract (1400ms) — the footer flips back to the resting
    // "Changes save automatically" copy after this.
    setTimeout(() => setSaved(false), 1400)
  }, [
    providerChain, apiKey, openaiBaseUrl, whisperModel, elevenlabsApiKey, replicateApiKey, sttReplicateModel,
    groqApiKey, deepgramApiKey, assemblyaiApiKey, mistralApiKey,
    sttApiKey, transcriptionLanguage, prompt,
    vocabulary, removedDefaultVocabulary, aiPostProcessing, launchAtStartup, allowUrlControl, allowUrlStart, checkForUpdates, dictationHotkey,
    dictateAndSendHotkey, commandHotkey, hotkeyMode, inputDeviceId, outputDeviceId, saveRecordings, silenceGate, trimSilence, silenceGateThresholdDbfs, restoreClipboard, clipboardRestoreDelayMs,
    outputRecordingHotkey, cleanupEnabled, cleanupMode, cleanupAuto, cleanupTemplates,
    aiProvider, aiBaseUrl, aiModel, anthropicApiKey,
    contextAwareTone, toneMap, windowTitlePermissionEnabled, snippets
  ])

  // Auto-save: persist whenever any setting changes (debounced). Skips the initial
  // load so we don't write straight back what we just read.
  const didAutoSaveInit = useRef(false)
  useEffect(() => {
    if (loading) return
    if (!didAutoSaveInit.current) {
      didAutoSaveInit.current = true
      return
    }
    const t = setTimeout(() => { handleSave() }, 400)
    return () => clearTimeout(t)
  }, [handleSave, loading])

  const s = makeStyles(theme)
  const credentials = {
    openai: apiKey, elevenlabs: elevenlabsApiKey, selfhosted: openaiBaseUrl, replicate: replicateApiKey,
    groq: groqApiKey, deepgram: deepgramApiKey, assemblyai: assemblyaiApiKey, mistral: mistralApiKey
  }
  const ready = isSetUp({ providerChain, credentials })
  const [canStoreKeys, setCanStoreKeys] = useState(true)
  useEffect(() => {
    window.api.settings.keyStorageAvailable().then(setCanStoreKeys).catch(() => {})
  }, [])
  const keysNotStored = !canStoreKeys && Object.entries(credentials).some(([id, key]) => id !== 'selfhosted' && !!key?.trim())

  if (loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: theme.bg }}>
        <TitleBar title="Whisperio Settings" />
        <div style={{ ...s.container, justifyContent: 'center', alignItems: 'center' }}>
          <p style={{ color: theme.textMuted }}>Loading...</p>
        </div>
      </div>
    )
  }

  if (loadError) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: theme.bg }}>
        <TitleBar title="Whisperio Settings" />
        <div style={{ ...s.container, justifyContent: 'center', alignItems: 'center', gap: '12px' }}>
          <p style={{ color: theme.textMuted }}>Failed to load settings.</p>
          <button
            onClick={() => { setLoading(true); loadSettings() }}
            style={s.button as React.CSSProperties}
          >Retry</button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: theme.bg }}>
      <TitleBar title={activeTab === 'recordings' ? 'Whisperio Recordings' : 'Whisperio Settings'} />

      <UpdateBanner state={updater} theme={theme} />

      {activeTab !== 'recordings' && (
        <StatusHeader
          dictationHotkey={dictationHotkey}
          providerChain={providerChain}
          cleanupEnabled={cleanupEnabled}
          ready={ready && !noMicrophone}
          noMicrophone={ready && noMicrophone}
          onSetUp={() => setActiveTab(ready ? 'audio' : 'providers')}
          theme={theme}
        />
      )}

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {/* Sidebar nav */}
        <nav style={s.sidebar} aria-label="Settings sections">
          <div style={s.sidebarLabel}>Settings</div>
          {navGroups.map((group) => (
            <div key={group.label} style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '8px' }}>
              <div style={{
                padding: '8px 10px 4px',
                fontFamily: 'var(--wsp-font-mono)',
                fontSize: '10px',
                fontWeight: 600,
                letterSpacing: '0.18em',
                textTransform: 'uppercase',
                color: theme.textMuted
              }}>
                {group.label}
              </div>
              {group.tabs.map((tab) => {
                const active = activeTab === tab.id
                return (
                  <button
                    key={tab.id}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setActiveTab(tab.id)}
                    style={{ ...s.navItem, ...(active ? s.navItemActive : {}) }}
                    onMouseEnter={(e) => {
                      if (!active) {
                        e.currentTarget.style.color = theme.text
                        e.currentTarget.style.background = theme.bgTertiary
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!active) {
                        e.currentTarget.style.color = theme.textSecondary
                        e.currentTarget.style.background = 'transparent'
                      }
                    }}
                  >
                    {active && (
                      <span style={{
                        position: 'absolute', left: 0, top: '7px', bottom: '7px', width: '3px',
                        borderRadius: '2px', background: theme.accent
                      }} />
                    )}
                    <span style={{ display: 'flex', flexShrink: 0, color: active ? theme.accentLight : theme.textMuted }}>
                      <NavIcon d={TAB_ICONS[tab.id]} />
                    </span>
                    {tab.label}
                  </button>
                )
              })}
            </div>
          ))}
          <div style={{ flex: 1 }} />
          <button
            style={{
              ...s.versionBadge,
              cursor: 'pointer',
              color: updater?.status === 'downloaded' ? theme.accent : theme.textMuted
            }}
            title={
              updater?.status === 'downloaded'
                ? `Update ${updater.version} ready — click to restart & install`
                : 'Click to check for updates'
            }
            onClick={() => {
              if (updater?.status === 'downloaded') window.api.updater.install()
              else window.api.updater.check()
            }}
          >
            <span style={{
              width: 6, height: 6, borderRadius: '50%',
              background: updater?.status === 'downloaded' || updater?.status === 'downloading' || updater?.status === 'checking'
                ? theme.accent
                : theme.success
            }} />
            {(updater?.currentVersion ?? appVersion) ? `v${updater?.currentVersion ?? appVersion}` : ''}
            {updater?.status === 'downloaded' && ' · update ready'}
            {updater?.status === 'downloading' && ` · ${updater.percent ?? 0}%`}
          </button>
        </nav>

        {/* Content column */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          {activeTab === 'recordings' ? (
            <RecordingsView />
          ) : (
            <>
              <div style={s.scrollArea}>
                <div style={s.container}>
                  {activeTab === 'general' && !ready && (
                    <GetStartedCard
                      hotkey={dictationHotkey || 'Ctrl+Shift+Space'}
                      hold={hotkeyMode === 'hold'}
                      onOpenProviders={() => setActiveTab('providers')}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'general' && (
                    <GeneralTab
                      launchAtStartup={launchAtStartup}
                      setLaunchAtStartup={setLaunchAtStartup}
                      checkForUpdates={checkForUpdates}
                      setCheckForUpdates={setCheckForUpdates}
                      restoreClipboard={restoreClipboard}
                      setRestoreClipboard={setRestoreClipboard}
                      clipboardRestoreDelayMs={clipboardRestoreDelayMs}
                      setClipboardRestoreDelayMs={setClipboardRestoreDelayMs}
                      allowUrlControl={allowUrlControl}
                      setAllowUrlControl={setAllowUrlControl}
                      allowUrlStart={allowUrlStart}
                      setAllowUrlStart={setAllowUrlStart}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'providers' && (
                    <ProvidersTab
                      credentials={credentials}
                      providerChain={providerChain}
                      setProviderChain={setProviderChain}
                      apiKey={apiKey}
                      setApiKey={setApiKey}
                      openaiBaseUrl={openaiBaseUrl}
                      setOpenaiBaseUrl={setOpenaiBaseUrl}
                      whisperModel={whisperModel}
                      setWhisperModel={setWhisperModel}
                      elevenlabsApiKey={elevenlabsApiKey}
                      setElevenlabsApiKey={setElevenlabsApiKey}
                      replicateApiKey={replicateApiKey}
                      setReplicateApiKey={setReplicateApiKey}
                      sttReplicateModel={sttReplicateModel}
                      setSttReplicateModel={setSttReplicateModel}
                      groqApiKey={groqApiKey}
                      setGroqApiKey={setGroqApiKey}
                      deepgramApiKey={deepgramApiKey}
                      setDeepgramApiKey={setDeepgramApiKey}
                      assemblyaiApiKey={assemblyaiApiKey}
                      setAssemblyaiApiKey={setAssemblyaiApiKey}
                      mistralApiKey={mistralApiKey}
                      setMistralApiKey={setMistralApiKey}
                      sttApiKey={sttApiKey}
                      setSttApiKey={setSttApiKey}
                      transcriptionLanguage={transcriptionLanguage}
                      setTranscriptionLanguage={setTranscriptionLanguage}
                      prompt={prompt}
                      setPrompt={setPrompt}
                      vocabulary={vocabulary}
                      setVocabulary={setVocabulary}
                      removedDefaultVocabulary={removedDefaultVocabulary}
                      setRemovedDefaultVocabulary={setRemovedDefaultVocabulary}
                      cleanupEnabled={cleanupEnabled}
                      setCleanupEnabled={setCleanupEnabled}
                      cleanupMode={cleanupMode}
                      setCleanupMode={setCleanupMode}
                      cleanupAuto={cleanupAuto}
                      setCleanupAuto={setCleanupAuto}
                      cleanupTemplates={cleanupTemplates}
                      setCleanupTemplates={setCleanupTemplates}
                      aiProvider={aiProvider}
                      setAiProvider={setAiProvider}
                      aiBaseUrl={aiBaseUrl}
                      setAiBaseUrl={setAiBaseUrl}
                      aiModel={aiModel}
                      setAiModel={setAiModel}
                      anthropicApiKey={anthropicApiKey}
                      setAnthropicApiKey={setAnthropicApiKey}
                      contextAwareTone={contextAwareTone}
                      setContextAwareTone={setContextAwareTone}
                      toneMap={toneMap}
                      setToneMap={setToneMap}
                      windowTitlePermissionEnabled={windowTitlePermissionEnabled}
                      setWindowTitlePermissionEnabled={setWindowTitlePermissionEnabled}
                      snippets={snippets}
                      setSnippets={setSnippets}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'audio' && (
                    <AudioTab
                      inputDeviceId={inputDeviceId}
                      setInputDeviceId={setInputDeviceId}
                      saveRecordings={saveRecordings}
                      silenceGate={silenceGate}
                      setSilenceGate={setSilenceGate}
                      silenceGateThresholdDbfs={silenceGateThresholdDbfs}
                      setSilenceGateThresholdDbfs={setSilenceGateThresholdDbfs}
                      trimSilence={trimSilence}
                      setTrimSilence={setTrimSilence}
                      setSaveRecordings={setSaveRecordings}
                      inputDevices={inputDevices}
                      onShowDeviceNames={deviceNamesHidden ? showDeviceNames : undefined}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'hotkeys' && (
                    <HotkeysTab
                      dictationHotkey={dictationHotkey}
                      setDictationHotkey={setDictationHotkey}
                      dictateAndSendHotkey={dictateAndSendHotkey}
                      setDictateAndSendHotkey={setDictateAndSendHotkey}
                      commandHotkey={commandHotkey}
                      setCommandHotkey={setCommandHotkey}
                      hotkeyMode={hotkeyMode}
                      setHotkeyMode={setHotkeyMode}
                      outputRecordingHotkey={outputRecordingHotkey}
                      setOutputRecordingHotkey={setOutputRecordingHotkey}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'sync' && (
                    <SyncTab s={s} theme={theme} />
                  )}

                  {activeTab === 'privacy' && <PrivacyPanel s={s} theme={theme} />}

                  {activeTab === 'usage' && (
                    <>
                      <UsagePanel s={s} theme={theme} />
                      <RecentErrorsPanel s={s} theme={theme} />
                    </>
                  )}

                  {activeTab === 'updates' && (
                    <UpdatesTab state={updater} s={s} theme={theme} />
                  )}
                </div>
              </div>

              {/* Auto-save footer — settings persist on change */}
              <div style={s.saveBar}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  color: saveError ? theme.danger : keysNotStored ? theme.textSecondary : saved ? theme.success : theme.accent,
                  transition: 'color 0.2s'
                }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d={saveError ? 'M18 6 6 18M6 6l12 12' : 'M20 6L9 17l-5-5'} />
                  </svg>
                  <span role="status" style={{ fontSize: '12.5px', fontWeight: 600 }}>
                    {saveError ? 'Settings file is locked — changes not saved, try again' : keysNotStored ? 'Saved, except API keys: they are forgotten when you quit' : saved ? 'Saved' : 'Changes save automatically'}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/* ─── Tab: Audio ─── */

function AudioTab({
  inputDeviceId, setInputDeviceId,
  saveRecordings, setSaveRecordings,
  silenceGate, setSilenceGate,
  silenceGateThresholdDbfs, setSilenceGateThresholdDbfs,
  trimSilence, setTrimSilence,
  inputDevices, onShowDeviceNames,
  s, theme
}: {
  inputDeviceId: string
  setInputDeviceId: (v: string) => void
  saveRecordings: boolean
  setSaveRecordings: (v: boolean) => void
  silenceGate: boolean
  setSilenceGate: (v: boolean) => void
  silenceGateThresholdDbfs: number
  setSilenceGateThresholdDbfs: (v: number) => void
  trimSilence: boolean
  setTrimSilence: (v: boolean) => void
  inputDevices: MediaDeviceOption[]
  /** Set only when the system hides the names until access is granted. */
  onShowDeviceNames?: () => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [recordingCount, setRecordingCount] = useState<number | null>(null)

  useEffect(() => {
    window.api.recordings.list().then((list) => setRecordingCount(list.length))
  }, [])

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Input Device (Microphone)" s={s} theme={theme} />
        <select
          aria-label="Input device"
          value={inputDeviceId}
          onChange={(e) => setInputDeviceId(e.target.value)}
          style={s.select}
        >
          <option value="">System Default</option>
          {inputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
          ))}
        </select>
        {onShowDeviceNames && (
          <button type="button" onClick={onShowDeviceNames} style={{ ...s.button, marginTop: 8 }}>
            Allow microphone access to see device names
          </button>
        )}
      </div>

      <div style={s.card}>
        <SectionHeader title="Recording" s={s} theme={theme} />
        <ToggleRow
          label="Save recordings to disk"
          description="Keep audio files for playback and reprocessing"
          checked={saveRecordings}
          onChange={setSaveRecordings}
          theme={theme}
        />
        <ToggleRow
          label="Skip silent recordings (don't send audio with no speech)"
          description="Saves cost and avoids made-up text on silent audio. Acts only when 'Save recordings to disk' is on, so a skipped clip is never lost."
          checked={silenceGate}
          onChange={setSilenceGate}
          theme={theme}
        />
        {silenceGate && (
          <div style={{ padding: '4px 0 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="range"
                min={-70}
                max={-30}
                step={1}
                value={silenceGateThresholdDbfs}
                onChange={(e) => setSilenceGateThresholdDbfs(Math.min(-30, Math.max(-70, Number(e.target.value))))}
                aria-label="Silence gate threshold (dBFS)"
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: '12px', color: theme.textMuted, minWidth: '64px', textAlign: 'right' }}>
                {silenceGateThresholdDbfs} dBFS
              </span>
            </div>
            <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>
              Lower = more sensitive to quiet speech
            </div>
          </div>
        )}
        <ToggleRow
          label="Trim long silence at start/end before sending"
          description="When 1 s or more of silence is cut, sends the shorter audio as 16 kHz WAV, but only when that file is smaller than the original and within the provider size limit (otherwise the original is sent). The saved recording stays untouched"
          checked={trimSilence}
          onChange={setTrimSilence}
          theme={theme}
        />
        {recordingCount !== null && recordingCount > 0 && (
          <button
            onClick={() => window.api.recordings.openWindow()}
            style={{
              background: 'transparent',
              border: `1px solid ${theme.border}`,
              borderRadius: '8px',
              padding: '8px 14px',
              fontSize: '13px',
              color: theme.accent,
              cursor: 'pointer',
              fontFamily: 'var(--wsp-font-sans)',
              fontWeight: 500,
              marginTop: '4px',
              transition: 'border-color 0.2s, background 0.2s'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = theme.accent
              e.currentTarget.style.background = tint(theme.accent, 8)
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = theme.border
              e.currentTarget.style.background = 'transparent'
            }}
          >
            {recordingCount} recording{recordingCount !== 1 ? 's' : ''} saved — View all
          </button>
        )}
      </div>
    </>
  )
}

/* ─── Tab: Hotkeys ─── */

type HotkeyField = 'dictation' | 'send' | 'command' | 'output'

/** Hotkey recorder row — Keycaps + Change/Cancel + clear ×, per
 * docs/design/wz-tabs.jsx's HotkeyRecorderField. Key-capture itself lives in
 * HotkeysTab's window-level listener (unchanged); this only renders it and
 * exposes Change (start) / Cancel (abort) / × (clear) as buttons instead of
 * a fake readonly text input. */
function HotkeyInput({
  label,
  value,
  placeholder,
  isRecording,
  liveKeys,
  onStartRecording,
  onCancelRecording,
  onClear,
  theme,
  first
}: {
  label: string
  value: string
  placeholder: string
  isRecording: boolean
  liveKeys: string
  onStartRecording: () => void
  onCancelRecording: () => void
  onClear: () => void
  theme: Theme
  first?: boolean
}): ReactElement {
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '10px 0',
      borderTop: first ? 'none' : `1px solid ${theme.border}`
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>{label}</div>
        {!value && !isRecording && placeholder && (
          <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>{placeholder}</div>
        )}
      </div>

      {isRecording ? (
        <span style={{
          fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', fontWeight: 600,
          color: theme.accent, whiteSpace: 'nowrap'
        }} role="status">
          {liveKeys || 'Press keys…'}
        </span>
      ) : (
        <Keycaps combo={value} theme={theme} />
      )}

      <button
        aria-label={`${isRecording ? 'Cancel' : 'Change'} ${label}`}
        onClick={isRecording ? onCancelRecording : onStartRecording}
        style={{
          background: isRecording ? theme.accent : theme.inputBg,
          border: `1px solid ${isRecording ? theme.accent : theme.border}`,
          borderRadius: '8px',
          padding: '6px 13px',
          fontSize: '12px',
          fontWeight: 600,
          color: isRecording ? theme.accentInk : theme.textSecondary,
          cursor: 'pointer',
          fontFamily: 'var(--wsp-font-sans)',
          flexShrink: 0,
          transition: 'background 0.15s, color 0.15s, border-color 0.15s'
        }}
      >
        {isRecording ? 'Cancel' : 'Change'}
      </button>

      {value && !isRecording && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onClear()
          }}
          style={{
            background: theme.bgTertiary,
            border: `1px solid ${theme.border}`,
            borderRadius: '8px',
            width: '30px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            color: theme.textMuted,
            fontSize: '15px',
            fontFamily: 'var(--wsp-font-sans)',
            flexShrink: 0,
            transition: 'color 0.15s, border-color 0.15s'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = theme.text
            e.currentTarget.style.borderColor = theme.accent
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = theme.textMuted
            e.currentTarget.style.borderColor = theme.border
          }}
          title="Clear hotkey"
          aria-label={`Clear ${label}`}
        >
          ×
        </button>
      )}
    </div>
  )
}

function HotkeysTab({
  dictationHotkey, setDictationHotkey,
  dictateAndSendHotkey, setDictateAndSendHotkey,
  commandHotkey, setCommandHotkey,
  hotkeyMode, setHotkeyMode,
  outputRecordingHotkey, setOutputRecordingHotkey,
  s, theme
}: {
  dictationHotkey: string
  setDictationHotkey: (v: string) => void
  dictateAndSendHotkey: string
  setDictateAndSendHotkey: (v: string) => void
  commandHotkey: string
  setCommandHotkey: (v: string) => void
  hotkeyMode: 'toggle' | 'hold'
  setHotkeyMode: (v: 'toggle' | 'hold') => void
  outputRecordingHotkey: string
  setOutputRecordingHotkey: (v: string) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(null)
  const [liveKeys, setLiveKeys] = useState('')
  /** The last combination that would have blocked ordinary typing. */
  const [refused, setRefused] = useState('')
  // Global hotkeys are switched off while a new one is being recorded. Leaving
  // the tab in the middle must switch them back on, or dictation stays dead.
  const pausedRef = useRef(false)
  useEffect(() => () => {
    if (!pausedRef.current) return
    pausedRef.current = false
    window.api.settings.resumeHotkeys()
  }, [])

  const startRecording = useCallback((field: HotkeyField) => {
    pausedRef.current = true
    window.api.settings.pauseHotkeys()
    setRecordingField(field)
    setLiveKeys('')
    setRefused('')
  }, [])

  const stopRecording = useCallback((combo?: string) => {
    if (combo !== undefined && recordingField) {
      const setter = recordingField === 'dictation'
        ? setDictationHotkey
        : recordingField === 'send'
          ? setDictateAndSendHotkey
          : recordingField === 'command'
            ? setCommandHotkey
            : setOutputRecordingHotkey
      setter(combo)
    }
    setRecordingField(null)
    setLiveKeys('')
    setRefused('')
    pausedRef.current = false
    window.api.settings.resumeHotkeys()
  }, [recordingField, setDictationHotkey, setDictateAndSendHotkey, setCommandHotkey, setOutputRecordingHotkey])

  useEffect(() => {
    if (!recordingField) return

    const modifierKeys = new Set(['Control', 'Alt', 'Shift', 'Meta'])
    const pressed = new Set<string>()
    let bestCombo = ''

    function toAccelerator(key: string): string {
      if (key === ' ') return 'Space'
      if (key === '+') return 'Plus'
      if (key === 'ArrowUp') return 'Up'
      if (key === 'ArrowDown') return 'Down'
      if (key === 'ArrowLeft') return 'Left'
      if (key === 'ArrowRight') return 'Right'
      if (key.startsWith('F') && key.length >= 2 && !isNaN(Number(key.slice(1)))) return key
      if (key === 'Enter') return 'Enter'
      if (key === 'Tab') return 'Tab'
      if (key === 'Backspace') return 'Backspace'
      if (key === 'Delete') return 'Delete'
      if (key === 'Insert') return 'Insert'
      if (key === 'Home') return 'Home'
      if (key === 'End') return 'End'
      if (key === 'PageUp') return 'PageUp'
      if (key === 'PageDown') return 'PageDown'
      if (key === 'PrintScreen') return 'PrintScreen'
      if (key === 'ScrollLock') return 'ScrollLock'
      if (key === 'Pause') return 'Pause'
      if (key === 'NumLock') return 'numlk'
      if (key.length === 1) return key.toUpperCase()
      return key
    }

    function buildCombo(): string {
      const parts: string[] = []
      if (pressed.has('Control')) parts.push('Ctrl')
      if (pressed.has('Alt')) parts.push('Alt')
      if (pressed.has('Shift')) parts.push('Shift')
      if (pressed.has('Meta')) parts.push('Meta')
      for (const k of pressed) {
        if (!modifierKeys.has(k)) parts.push(toAccelerator(k))
      }
      return parts.join('+')
    }

    function handleKeyDown(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()

      if (e.key === 'Escape' && pressed.size === 0) {
        stopRecording()
        return
      }

      pressed.add(modifierKeys.has(e.key) ? e.key : e.key)
      bestCombo = buildCombo()
      setLiveKeys(bestCombo)
    }

    function handleKeyUp(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()

      pressed.delete(e.key)

      if (pressed.size === 0 && bestCombo) {
        // All keys released — finalize
        if (isSafeHotkey(bestCombo)) stopRecording(bestCombo)
        else {
          setRefused(bestCombo)
          setLiveKeys('')
          bestCombo = ''
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keyup', handleKeyUp, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keyup', handleKeyUp, true)
    }
  }, [recordingField, stopRecording])

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Keyboard Shortcuts" s={s} theme={theme} />

        <HotkeyInput
          label="Dictation Hotkey"
          value={dictationHotkey}
          placeholder="Ctrl+Shift+Space (default)"
          isRecording={recordingField === 'dictation'}
          liveKeys={recordingField === 'dictation' ? liveKeys : ''}
          onStartRecording={() => startRecording('dictation')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictationHotkey('')}
          theme={theme}
          first
        />

        <div style={{ marginTop: '10px', marginBottom: '6px' }}>
          <label htmlFor="hotkey-mode" style={s.label}>Dictation Hotkey Mode</label>
          <select id="hotkey-mode"
            value={hotkeyMode}
            onChange={(e) => setHotkeyMode(e.target.value === 'hold' ? 'hold' : 'toggle')}
            style={s.select}
          >
            <option value="toggle">Toggle (press to start, press again to stop)</option>
            <option value="hold">Hold to talk</option>
          </select>
          <span style={s.hint}>{hotkeyMode === 'hold' ? 'Hold the hotkey while speaking, release to transcribe.' : 'Press the hotkey, speak, press it again to transcribe.'}</span>
        </div>

        <HotkeyInput
          label="Dictate & Send Hotkey"
          value={dictateAndSendHotkey}
          placeholder=""
          isRecording={recordingField === 'send'}
          liveKeys={recordingField === 'send' ? liveKeys : ''}
          onStartRecording={() => startRecording('send')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictateAndSendHotkey('')}
          theme={theme}
        />

        <HotkeyInput
          label="Command Mode Hotkey"
          value={commandHotkey}
          placeholder="Speak an instruction, and the copied text is rewritten"
          isRecording={recordingField === 'command'}
          liveKeys={recordingField === 'command' ? liveKeys : ''}
          onStartRecording={() => startRecording('command')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setCommandHotkey('')}
          theme={theme}
        />

        <HotkeyInput
          label="Output Recording Hotkey"
          value={outputRecordingHotkey}
          placeholder=""
          isRecording={recordingField === 'output'}
          liveKeys={recordingField === 'output' ? liveKeys : ''}
          onStartRecording={() => startRecording('output')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setOutputRecordingHotkey('')}
          theme={theme}
        />

        {refused && (
          <div role="alert" style={{ marginTop: '12px', fontSize: '12.5px', color: theme.danger }}>
            {refused} would stop working in every other program. Add Ctrl, Alt or {navigator.platform.startsWith('Mac') ? 'Cmd' : 'Win'}, or use a function key.
          </div>
        )}
        <span style={{ ...s.hint, marginTop: '16px', display: 'block' }}>
          Click Change to record a hotkey. Press and release keys to set. Escape or Cancel to abort.
        </span>
      </div>
    </>
  )
}

/* ─── Tab: Sync (GitHub secret store) ─── */

type GithubStatus = Awaited<ReturnType<Window['api']['github']['status']>>
type GithubRepo = Awaited<ReturnType<Window['api']['github']['listRepos']>>[number]

/**
 * GitHub secret-store tab. The renderer never sees the access token or the
 * encryption key — it only drives the main-process flow (connect → pick repo →
 * push/pull) and shows status. Secrets are sealed client-side in main before
 * they ever reach GitHub.
 */
function SyncTab({ s, theme }: { s: ReturnType<typeof makeStyles>; theme: Theme }): ReactElement {
  const [status, setStatus] = useState<GithubStatus | null>(null)
  const [prompt, setPrompt] = useState<{ userCode: string; verificationUri: string } | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [repos, setRepos] = useState<GithubRepo[] | null>(null)
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState<'push' | 'pull' | null>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = useCallback(async () => {
    const st = await window.api.github.status()
    setStatus(st)
    return st
  }, [])

  useEffect(() => {
    refresh()
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [refresh])

  const flash = useCallback((kind: 'ok' | 'err', text: string) => {
    setMessage({ kind, text })
    setTimeout(() => setMessage(null), 4000)
  }, [])

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true)
    try {
      setRepos(await window.api.github.listRepos())
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Failed to load repositories')
    } finally {
      setLoadingRepos(false)
    }
  }, [flash])

  const poll = useCallback(async () => {
    try {
      const r = await window.api.github.poll()
      if (r.status === 'pending') {
        pollTimer.current = setTimeout(poll, 5000)
        return
      }
      setConnecting(false)
      setPrompt(null)
      if (r.status === 'authorized') {
        await refresh()
        loadRepos()
        flash('ok', `Connected as ${r.user || 'GitHub user'}`)
      } else if (r.status === 'expired') {
        flash('err', 'Authorization expired — please try again')
      } else if (r.status === 'denied') {
        flash('err', 'Authorization was denied')
      } else {
        flash('err', r.message || 'Connection failed')
      }
    } catch (e) {
      setConnecting(false)
      setPrompt(null)
      flash('err', e instanceof Error ? e.message : 'Connection failed')
    }
  }, [refresh, loadRepos, flash])

  const handleConnect = useCallback(async () => {
    setConnecting(true)
    setMessage(null)
    try {
      const p = await window.api.github.connect()
      setPrompt({ userCode: p.userCode, verificationUri: p.verificationUri })
      pollTimer.current = setTimeout(poll, 5000)
    } catch (e) {
      setConnecting(false)
      flash('err', e instanceof Error ? e.message : 'Could not start GitHub connection')
    }
  }, [poll, flash])

  const handleSelectRepo = useCallback(async (repo: GithubRepo) => {
    await window.api.github.selectRepo(repo.fullName, repo.defaultBranch)
    setPicking(false)
    await refresh()
    flash('ok', `Store set to ${repo.fullName}`)
  }, [refresh, flash])

  const handleDisconnect = useCallback(async () => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setPrompt(null)
    setRepos(null)
    setStatus(await window.api.github.disconnect())
  }, [])

  const handlePush = useCallback(async () => {
    setBusy('push')
    try {
      const r = await window.api.github.push()
      flash('ok', `Encrypted secrets pushed to ${r.path}`)
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Push failed')
    } finally {
      setBusy(null)
    }
  }, [flash])

  const handlePull = useCallback(async () => {
    setBusy('pull')
    try {
      const r = await window.api.github.pull()
      flash('ok', `Pulled & decrypted ${r.keys.length} secret${r.keys.length === 1 ? '' : 's'}`)
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Pull failed')
    } finally {
      setBusy(null)
    }
  }, [flash])

  const btnPrimary: React.CSSProperties = {
    background: theme.accent, color: theme.accentInk, border: 'none', borderRadius: '8px',
    padding: '9px 18px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
    fontFamily: 'var(--wsp-font-sans)'
  }
  const btnGhost: React.CSSProperties = {
    background: 'transparent', color: theme.accent, border: `1px solid ${theme.border}`,
    borderRadius: '8px', padding: '9px 18px', fontSize: '13px', fontWeight: 500,
    cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)'
  }

  if (!status) {
    return <div style={s.card}><span style={s.hint}>Loading…</span></div>
  }

  const showPicker = status.connected && (picking || !status.repo)

  return (
    <>
      {/* Security explainer — always visible */}
      <div style={{ ...s.card, background: tint(theme.accent, 5), border: `1px solid ${tint(theme.accent, 20)}`, borderRadius: '10px', padding: '14px 16px' }}>
        <SectionHeader title="Encrypted secret store" s={s} theme={theme} />
        <span style={s.hint}>
          Connect a GitHub repo to back up your API keys. Everything is encrypted on THIS device
          with AES-256-GCM before it leaves the app — the key stays in this system&apos;s secure storage and is
          never uploaded. Only unreadable ciphertext is committed to the repo, so GitHub and any
          collaborators can never see your keys.
        </span>
      </div>

      {message && (
        <div style={{
          ...s.card, padding: '10px 14px', borderRadius: '8px',
          background: message.kind === 'ok' ? tint(theme.success, 9) : tint(theme.danger, 9),
          border: `1px solid ${message.kind === 'ok' ? tint(theme.success, 33) : tint(theme.danger, 33)}`
        }}>
          <span style={{ fontSize: '12.5px', color: message.kind === 'ok' ? theme.success : theme.danger, fontWeight: 500 }}>
            {message.text}
          </span>
        </div>
      )}

      {!status.vaultAvailable && (
        <div style={s.card}>
          <span style={{ fontSize: '13px', color: theme.danger, fontWeight: 600 }}>Secure storage unavailable</span>
          <span style={s.hint}>
            Secure storage isn’t available on this system, so Whisperio will not sync secrets
            (it refuses to store them unencrypted). Sync is disabled.
          </span>
        </div>
      )}

      {status.vaultAvailable && !status.clientConfigured && (
        <div style={s.card}>
          <SectionHeader title="Setup required" s={s} theme={theme} />
          <span style={s.hint}>
            A GitHub OAuth App (with Device Flow enabled and the <code>repo</code> scope) must be
            configured for this build. Set <code>WHISPERIO_GITHUB_CLIENT_ID</code> to its client id,
            then restart Whisperio. The connection flow below activates once it’s set.
          </span>
        </div>
      )}

      {/* Connection card */}
      {status.vaultAvailable && status.clientConfigured && (
        <div style={s.card}>
          <SectionHeader title="GitHub connection" s={s} theme={theme} />

          {!status.connected && !prompt && (
            <>
              <span style={s.hint}>Authorize Whisperio in your browser to use a repo as your secret store.</span>
              <div>
                <button onClick={handleConnect} disabled={connecting} style={{ ...btnPrimary, opacity: connecting ? 0.6 : 1 }}>
                  {connecting ? 'Starting…' : 'Connect GitHub'}
                </button>
              </div>
            </>
          )}

          {prompt && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <span style={s.hint}>
                Your browser opened <b>{prompt.verificationUri}</b>. Enter this code to authorize, then
                come back — Whisperio is waiting.
              </span>
              <div style={{
                fontFamily: 'var(--wsp-font-mono)', fontSize: '26px', fontWeight: 700,
                letterSpacing: '0.22em', color: theme.accent, padding: '10px 0'
              }}>{prompt.userCode}</div>
              <span style={{ fontSize: '11px', color: theme.textMuted }}>Waiting for authorization…</span>
            </div>
          )}

          {status.connected && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: theme.success, boxShadow: `0 0 6px ${theme.success}` }} />
              <span style={{ fontSize: '13px', color: theme.text, fontWeight: 600 }}>
                Connected{status.user ? ` as ${status.user}` : ''}
              </span>
              <div style={{ flex: 1 }} />
              <button onClick={handleDisconnect} style={{ ...btnGhost, color: theme.danger, padding: '6px 12px', fontSize: '12px' }}>Disconnect</button>
            </div>
          )}
        </div>
      )}

      {/* Repo picker */}
      {showPicker && (
        <div style={s.card}>
          <SectionHeader title="Choose store repository" s={s} theme={theme} />
          {!repos && !loadingRepos && (
            <button onClick={loadRepos} style={btnGhost}>Load my repositories</button>
          )}
          {loadingRepos && <span style={s.hint}>Loading repositories…</span>}
          {repos && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '260px', overflowY: 'auto' }}>
              {repos.length === 0 && <span style={s.hint}>No repositories found.</span>}
              {repos.map((r) => (
                <button key={r.fullName} onClick={() => handleSelectRepo(r)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px', textAlign: 'left',
                    padding: '9px 11px', borderRadius: '8px', cursor: 'pointer',
                    background: r.fullName === status.repo ? tint(theme.accent, 9) : theme.inputBg,
                    border: `1px solid ${r.fullName === status.repo ? tint(theme.accent, 33) : theme.inputBorder}`,
                    fontFamily: 'var(--wsp-font-sans)'
                  }}>
                  <span style={{ fontSize: '13px', fontWeight: 500, color: theme.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.fullName}</span>
                  <span style={{
                    fontSize: '10px', fontWeight: 600, padding: '2px 7px', borderRadius: '999px',
                    background: r.private ? tint(theme.accent, 13) : theme.bgTertiary, color: r.private ? theme.accent : theme.textMuted
                  }}>{r.private ? 'private' : 'public'}</span>
                </button>
              ))}
            </div>
          )}
          {status.repo && (
            <button onClick={() => setPicking(false)} style={{ ...btnGhost, alignSelf: 'flex-start', padding: '6px 12px', fontSize: '12px' }}>Cancel</button>
          )}
        </div>
      )}

      {/* Sync actions */}
      {status.connected && status.repo && !picking && (
        <div style={s.card}>
          <SectionHeader title="Secret store" s={s} theme={theme} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={s.hint}>Store repo:</span>
            <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', color: theme.text }}>{status.repo}</span>
            <span style={{ fontSize: '11px', color: theme.textMuted }}>({status.branch || 'default'})</span>
            <button onClick={() => { setPicking(true); if (!repos) loadRepos() }} style={{ ...btnGhost, padding: '4px 10px', fontSize: '11px' }}>Change</button>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button onClick={handlePush} disabled={busy !== null} style={{ ...btnPrimary, opacity: busy ? 0.6 : 1 }}>
              {busy === 'push' ? 'Encrypting & pushing…' : 'Encrypt & push'}
            </button>
            <button onClick={handlePull} disabled={busy !== null} style={{ ...btnGhost, opacity: busy ? 0.6 : 1 }}>
              {busy === 'pull' ? 'Pulling & decrypting…' : 'Pull & decrypt'}
            </button>
          </div>
          <span style={{ ...s.hint, marginTop: '6px' }}>
            Push encrypts your current API keys and commits the result. Pull restores them on this
            computer. Another computer cannot read them, because the encryption key never leaves this one.
          </span>
        </div>
      )}
    </>
  )
}
