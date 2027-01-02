import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { useTheme } from '../../ThemeContext'
import { TitleBar } from '../common/TitleBar'
import { RecordingsView } from '../recordings/RecordingsPanel'
import { type CleanupMode, type AiProvider, type CleanupTemplate } from './CleanupPanel'
import { type ToneProfileId } from './ContextTonePanel'
import { SnippetsPanel, type SnippetEntry } from './SnippetsPanel'
import { UsagePanel } from './UsagePanel'
import { PrivacyPanel } from './PrivacyPanel'
import { undecidedAiServer } from '../../../shared/aiServer'
import { keysOf, withoutUnchangedKeys } from '../../../shared/providerKeyFields'
import { isMediaKey, LEGACY_COMMAND_HOTKEY } from '../../../shared/hotkey'
import { serverOrigin } from '../../../shared/serverOrigin'
import { providerName } from '../../providerNames'
import { makeStyles } from './styles'
import { StatusHeader } from './StatusHeader'
import { isSetUp } from './setupState'
import { useUpdater, UpdateBanner, UpdatesTab } from './UpdatesTab'
import { RecentErrorsPanel } from './RecentErrorsPanel'
import { TryItCard, GeneralTab } from './GeneralTab'
import { GetStartedCard } from './GetStartedCard'
import { ProvidersTab } from './ProvidersTab'
import { AiTextTab } from './AiTextTab'
import type { ServerAnswer } from './SelfhostedSettings'
import { type MediaDeviceOption, AudioTab } from './AudioTab'
import { HotkeysTab, hotkeyTrouble, HOLD_WORKS } from './HotkeysTab'
import { SyncTab } from './SyncTab'

type TabId = 'general' | 'providers' | 'ai' | 'snippets' | 'audio' | 'hotkeys' | 'sync' | 'recordings' | 'privacy' | 'usage' | 'updates'

type NavGroup = {
  label: string
  tabs: { id: TabId; label: string }[]
}

const TAB_ICONS: Record<string, string> = {
  general: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  providers: 'M12 2 2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  ai: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 16v5M16.5 18.5h5',
  snippets: 'M4 6h16M4 12h10M4 18h7M17 14l4 3-4 3',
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
  aiServerKey: string
  aiServerKeyServer: string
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
  Partial<ProviderKeySettings> & {
    /** Stored, but main could not read them, so they come as ''. */
    unreadableKeys?: string[]
    settingsUnknown?: 'damaged'
  }

type HotkeyStatus = Awaited<ReturnType<Window['api']['settings']['hotkeyStatus']>>

/** How often an own server is asked whether it is still there, while the window can be seen. */
const ASK_SERVER_EVERY_MS = 30_000

export function SettingsForm(): ReactElement {
  const { theme } = useTheme()

  // --- State ---
  /** Sync needs an app id of GitHub that the builds do not have; without it the tab leads nowhere. */
  const [canSync, setCanSync] = useState(false)
  useEffect(() => {
    void (async () => {
      try {
        const { clientConfigured, connected } = await window.api.github.status()
        setCanSync(clientConfigured || connected)
      } catch { /* not offered */ }
    })()
  }, [])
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
      label: 'Text',
      tabs: [
        { id: 'ai', label: 'AI text' },
        { id: 'snippets', label: 'Snippets' }
      ]
    },
    {
      label: 'Library',
      tabs: [
        ...(canSync ? [{ id: 'sync' as const, label: 'Sync' }] : []),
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
  const [settingsDamaged, setSettingsDamaged] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState(false)
  /** The keys as main has them. Only a key that differs is sent back. */
  const knownKeys = useRef<Record<string, string>>({})
  const [keysUnreadable, setKeysUnreadable] = useState(false)
  /** False = Windows says it will not start the app, whatever the switch says. */
  const [starts, setStarts] = useState<boolean | null>(null)
  const askWindows = useCallback(() => { void window.api.settings.startsWithSystem?.().then(setStarts, () => setStarts(null)) }, [])
  useEffect(() => {
    askWindows()
    // Back from the settings of Windows.
    window.addEventListener('focus', askWindows)
    return () => window.removeEventListener('focus', askWindows)
  }, [askWindows])
  /** The warning comes before the answer to the save that caused it. */
  const keyWarning = useRef(false)
  const [keysRefused, setKeysRefused] = useState(false)
  useEffect(() => window.api?.settings?.onSecureStorageWarning?.(() => { keyWarning.current = true }), [])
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
  const [startupAsked, setStartupAsked] = useState(true)
  const [commandHotkeyAsked, setCommandHotkeyAsked] = useState(true)
  const [checkForUpdates, setCheckForUpdates] = useState(true)
  const [allowUrlControl, setAllowUrlControl] = useState(false)
  const [allowUrlStart, setAllowUrlStart] = useState(false)

  // Providers
  const [sttProvider, setSttProvider] = useState('openai')
  const [providerChain, setProviderChain] = useState<string[]>(['openai'])
  const [apiKey, setApiKey] = useState('')
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('')
  const savedServer = useRef('')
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
  const [sttApiKeyServer, setSttApiKeyServer] = useState('')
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
  const [aiServerKey, setAiServerKey] = useState('')
  const [aiServerKeyServer, setAiServerKeyServer] = useState('')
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
  const [keepText, setKeepText] = useState(false)
  const [deleteAfterDays, setDeleteAfterDays] = useState(0)
  const [deleteAfterWhat, setDeleteAfterWhat] = useState<'audio' | 'all'>('audio')
  const [recordingSounds, setRecordingSounds] = useState(true)
  const [silenceGate, setSilenceGate] = useState(false)
  const [silenceGateThresholdDbfs, setSilenceGateThresholdDbfs] = useState(-50)
  const [trimSilence, setTrimSilence] = useState(false)
  const [stopAfterSilence, setStopAfterSilence] = useState(0)
  const [summaryWish, setSummaryWish] = useState('')
  const [restoreClipboard, setRestoreClipboard] = useState(false)
  const [lockTargetWindow, setLockTargetWindow] = useState(true)
  const [dictateAlwaysSends, setDictateAlwaysSends] = useState(false)
  const [livePaste, setLivePaste] = useState(false)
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
      knownKeys.current = keysOf(settings)
      setKeysUnreadable(!!settings.unreadableKeys?.length)
      setSettingsDamaged(settings.settingsUnknown === 'damaged')
      setSttProvider(settings.sttProvider ?? 'openai')
      setProviderChain(settings.providerChain ?? [settings.sttProvider ?? 'openai'])
      setApiKey(settings.openaiApiKey ?? '')
      setOpenaiBaseUrl(settings.openaiBaseUrl ?? '')
      savedServer.current = settings.openaiBaseUrl ?? ''
      setWhisperModel(settings.whisperModel ?? '')
      setElevenlabsApiKey(settings.elevenlabsApiKey ?? '')
      setReplicateApiKey(settings.replicateApiKey ?? '')
      setSttReplicateModel(settings.sttReplicateModel ?? '')
      setGroqApiKey(settings.groqApiKey ?? '')
      setDeepgramApiKey(settings.deepgramApiKey ?? '')
      setAssemblyaiApiKey(settings.assemblyaiApiKey ?? '')
      setMistralApiKey(settings.mistralApiKey ?? '')
      setSttApiKey(settings.sttApiKey ?? '')
      setSttApiKeyServer(settings.sttApiKeyServer ?? serverOrigin(settings.openaiBaseUrl))
      setTranscriptionLanguage(settings.transcriptionLanguage ?? 'auto')
      setPrompt(settings.transcriptionPrompt ?? '')
      setVocabulary(settings.customVocabulary ?? '')
      setRemovedDefaultVocabulary(settings.removedDefaultVocabulary ?? [])
      setAiPostProcessing(settings.aiPostProcessing ?? false)
      setLaunchAtStartup(settings.launchAtStartup ?? true)
      setStartupAsked(settings.startupAsked ?? true)
      setCommandHotkeyAsked(settings.commandHotkeyAsked ?? true)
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
      setKeepText(settings.keepText === true)
      setDeleteAfterDays(settings.deleteAfterDays ?? 0)
      setDeleteAfterWhat(settings.deleteAfterWhat === 'all' ? 'all' : 'audio')
      setRecordingSounds(settings.recordingSounds ?? true)
      setSilenceGate(settings.silenceGate ?? false)
      setSilenceGateThresholdDbfs(settings.silenceGateThresholdDbfs ?? -50)
      setTrimSilence(settings.trimSilence ?? false)
      setStopAfterSilence(settings.stopAfterSilence ?? 0)
      setSummaryWish(settings.summaryWish ?? '')
      setRestoreClipboard(settings.restoreClipboard ?? false)
      setLockTargetWindow(settings.lockTargetWindow ?? false)
      setDictateAlwaysSends(settings.dictateAlwaysSends ?? false)
      setLivePaste(settings.livePaste ?? false)
      setClipboardRestoreDelayMs(settings.clipboardRestoreDelayMs ?? 700)
      setOutputRecordingHotkey(settings.outputRecordingHotkey ?? '')
      setCleanupEnabled(settings.cleanupEnabled ?? false)
      setCleanupMode(settings.cleanupMode ?? 'light')
      setCleanupAuto(settings.cleanupAuto ?? false)
      setCleanupTemplates(settings.cleanupTemplates ?? [])
      setAiProvider(settings.aiProvider ?? 'openai')
      setAiBaseUrl(settings.aiBaseUrl ?? '')
      setAiServerKey(settings.aiServerKey ?? '')
      setAiServerKeyServer(settings.aiServerKeyServer ?? '')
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
  const handleSave = useCallback(async (): Promise<boolean> => {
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
      sttApiKeyServer,
      transcriptionLanguage,
      transcriptionPrompt: prompt,
      customVocabulary: vocabulary,
      removedDefaultVocabulary,
      aiPostProcessing,
      launchAtStartup,
      startupAsked,
      commandHotkeyAsked,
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
      keepText,
      deleteAfterDays,
      deleteAfterWhat,
      recordingSounds,
      silenceGate,
      silenceGateThresholdDbfs,
      trimSilence,
      stopAfterSilence,
      summaryWish,
      restoreClipboard,
      lockTargetWindow,
      dictateAlwaysSends,
      livePaste,
      clipboardRestoreDelayMs,
      outputRecordingHotkey,
      fallbackEnabled: providerChain.length > 1,
      cleanupEnabled,
      cleanupMode,
      cleanupAuto,
      cleanupTemplates,
      aiProvider,
      aiBaseUrl,
      aiServerKey,
      aiServerKeyServer,
      aiModel,
      anthropicApiKey,
      contextAwareTone,
      toneMap,
      windowTitlePermissionEnabled,
      snippets
    }
    // Main refuses to write while settings.json is locked/unreadable: surface it
    // (inline footer error) instead of an unhandled rejection + false "Saved".
    keyWarning.current = false
    const ok = await window.api.settings.save(
      // `aiProvider` widens ahead of preload's AppSettings type: preload's
      // `aiProvider` is still 'openai'|'anthropic'|'local' while both
      // settingsManager.ts's AiProvider and CleanupPanel's UI-facing
      // AiProvider now include 'replicate' (v1.5 PACZKA UI + LLM+ cleanup).
      // Safe because settingsManager.save() persists whatever string it's
      // given (no runtime validation against the TS union) — the cast can
      // be dropped once preload's AppSettings.aiProvider catches up (out of
      // scope for this package: preload/index.d.ts isn't in its file list).
      withoutUnchangedKeys(payload, knownKeys.current) as unknown as Parameters<Window['api']['settings']['save']>[0]
    ).then(() => true, () => false)
    setSaveError(!ok)
    setKeysRefused(keyWarning.current)
    if (!ok) return false
    knownKeys.current = keysOf(payload)
    askWindows()
    setSaved(true)
    // Saved pulse duration per docs/design/wz-shell-excerpts.jsx's auto-save
    // affordance contract (1400ms) — the footer flips back to the resting
    // "Changes save automatically" copy after this.
    setTimeout(() => setSaved(false), 1400)
    return true
  }, [
    providerChain, apiKey, openaiBaseUrl, whisperModel, elevenlabsApiKey, replicateApiKey, sttReplicateModel,
    groqApiKey, deepgramApiKey, assemblyaiApiKey, mistralApiKey,
    sttApiKey, sttApiKeyServer, transcriptionLanguage, prompt,
    vocabulary, removedDefaultVocabulary, aiPostProcessing, launchAtStartup, startupAsked, commandHotkeyAsked, allowUrlControl, allowUrlStart, checkForUpdates, dictationHotkey,
    dictateAndSendHotkey, commandHotkey, hotkeyMode, inputDeviceId, outputDeviceId, saveRecordings, keepText, deleteAfterDays, deleteAfterWhat, recordingSounds, silenceGate, trimSilence, stopAfterSilence, summaryWish, silenceGateThresholdDbfs, restoreClipboard, lockTargetWindow, dictateAlwaysSends, livePaste, clipboardRestoreDelayMs,
    outputRecordingHotkey, cleanupEnabled, cleanupMode, cleanupAuto, cleanupTemplates,
    aiProvider, aiBaseUrl, aiServerKey, aiServerKeyServer, aiModel, anthropicApiKey,
    contextAwareTone, toneMap, windowTitlePermissionEnabled, snippets, askWindows
  ])

  // Auto-save: persist whenever any setting changes (debounced). Skips the initial
  // load so we don't write straight back what we just read.
  const didAutoSaveInit = useRef(false)
  /** Saves the last change; null when there is nothing to save. */
  const unsaved = useRef<(() => Promise<unknown>) | null>(null)
  const saveNow = useCallback(() => {
    const save = unsaved.current
    unsaved.current = null
    void save?.()
  }, [])
  useEffect(() => {
    if (loading) return
    if (!didAutoSaveInit.current) {
      didAutoSaveInit.current = true
      return
    }
    unsaved.current = handleSave
    const t = setTimeout(saveNow, 400)
    return () => clearTimeout(t)
  }, [handleSave, loading, saveNow])
  /** Save first: loading puts back what is stored, over a key typed just now. The save that waits for the 400 ms must not come after the loading. */
  const saveAndLoad = (): void => {
    unsaved.current = null
    void handleSave().then((ok) => { if (ok) void loadSettings(); else unsaved.current = handleSave })
  }
  // The window may close before the 400 ms are over. The message to the main process still leaves from here.
  useEffect(() => {
    window.addEventListener('beforeunload', saveNow)
    window.addEventListener('pagehide', saveNow)
    return () => {
      window.removeEventListener('beforeunload', saveNow)
      window.removeEventListener('pagehide', saveNow)
      saveNow()
    }
  }, [saveNow])

  /** After a damaged file. Null takes the mark away; the update checks were off until now. */
  const confirmSettings = async (): Promise<void> => {
    if (!(await handleSave())) return
    const patch = { settingsUnknown: null, checkForUpdates } as Parameters<Window['api']['settings']['save']>[0]
    await window.api.settings.save(patch).then(() => setSettingsDamaged(false), () => setSaveError(true))
  }

  const s = makeStyles(theme)
  const credentials = {
    openai: apiKey, elevenlabs: elevenlabsApiKey, selfhosted: openaiBaseUrl, replicate: replicateApiKey,
    groq: groqApiKey, deepgram: deepgramApiKey, assemblyai: assemblyaiApiKey, mistral: mistralApiKey
  }
  /** What the providers said about these keys; null until the main process has answered for the first time. */
  const [states, setStates] = useState<Awaited<ReturnType<Window['api']['settings']['keyStates']>> | null>(null)
  /** Provider id -> a key that was checked without a clear answer, for example offline. */
  const [unclear, setUnclear] = useState<Record<string, string>>({})
  const noteUnclear = (id: string, key: string, ok: boolean | null): void => setUnclear((u) => ({ ...u, [id]: ok === null ? key : '' }))
  const keySetters: Record<string, (key: string) => void> = {
    openai: setApiKey, elevenlabs: setElevenlabsApiKey, replicate: setReplicateApiKey, groq: setGroqApiKey,
    deepgram: setDeepgramApiKey, assemblyai: setAssemblyaiApiKey, mistral: setMistralApiKey
  }
  const credentialsText = JSON.stringify(credentials)
  useEffect(() => {
    if (loading) return undefined
    let current = true
    const ask = (): void => {
      window.api.settings.keyStates(JSON.parse(credentialsText)).then((st) => { if (current) setStates(st) }).catch(() => {})
    }
    ask()
    const off = window.api.settings.onKeyStates(ask)
    return () => { current = false; off() }
  }, [credentialsText, loading])
  /** The key that goes to the server at the address in the field. */
  const serverKey = sttApiKeyServer === serverOrigin(openaiBaseUrl) ? sttApiKey : ''
  const [serverSaid, setServerSaid] = useState<ServerAnswer | null>(null)
  /** `by` = nobody pressed a button, so the last answer stays on the screen until the new one is there. */
  const checkServer = (address: string, model = whisperModel, by?: 'timer' | 'return', quick?: 'alive' | 'silent'): void => {
    if (!address.trim()) return
    const asked = { address, key: sttApiKeyServer === serverOrigin(address) ? sttApiKey : '' }
    const note = (said: Partial<ServerAnswer>): void =>
      setServerSaid((now) => (now?.address === address && now.key === asked.key ? { ...asked, ...said } : now))
    if (!by) setServerSaid({ ...asked, asking: true })
    void Promise.resolve(window.api.server?.check?.(address, sttApiKey, sttApiKeyServer, model, ...(quick ? [quick] : [])))
      .then((said) => {
        // Busy, maybe with a dictation, is not gone.
        if (said?.late && by === 'timer' && (quick === 'alive' || serverSaid?.sentSound)) return
        // Only sound can tell. It gets that once, and again only after it was gone.
        if (said?.unclear) { if (!serverSaid?.sentSound) checkServerNow.current(address, model, by); return }
        note(said ?? { ok: false, message: 'The server could not be checked.' })
      })
      .catch(() => note({ ok: false, message: 'The server could not be checked.' }))
  }
  const serverAnswer = serverSaid?.address === openaiBaseUrl && serverSaid.key === serverKey ? serverSaid : null
  const ownServer = providerChain.includes('selfhosted') && !!openaiBaseUrl.trim()
  // The saved address is asked by itself. One that is being typed is not: half of it may be somebody else's server.
  const askSaved = !loading && ownServer && !serverSaid && openaiBaseUrl === savedServer.current
  const askingServer = ownServer && (askSaved || serverAnswer?.asking === true)
  const checkServerNow = useRef(checkServer)
  checkServerNow.current = checkServer
  useEffect(() => { if (askSaved) checkServerNow.current(openaiBaseUrl) }, [askSaved, openaiBaseUrl])
  // Back from starting the server, or it has stopped in the meantime.
  const serverSpoke = ownServer && serverAnswer?.ok !== undefined
  const serverIsReady = serverAnswer?.ok === true
  useEffect(() => {
    if (!serverSpoke) return undefined
    const again = (): void => {
      if (document.visibilityState !== 'hidden') checkServerNow.current(openaiBaseUrl, undefined, 'return', serverIsReady ? 'alive' : undefined)
    }
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [serverSpoke, serverIsReady, openaiBaseUrl])
  // ... or it stops or starts while this window is in front.
  useEffect(() => {
    if (!serverSpoke) return undefined
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') checkServerNow.current(openaiBaseUrl, undefined, 'timer', serverIsReady ? 'alive' : 'silent')
    }, ASK_SERVER_EVERY_MS)
    return () => clearInterval(timer)
  }, [serverSpoke, serverIsReady, openaiBaseUrl])
  const keyOf = (id: string): string => (credentials as Record<string, string>)[id] ?? ''
  const works = (id: string): boolean => id === 'parakeet' ||
    (id === 'selfhosted' ? serverAnswer?.ok === true : !!keyOf(id).trim() && (!states || states[id] === 'known' || states[id] === 'accepted'))
  const ready = providerChain.some(works)
  const refusedName = providerChain.find((id) => !!keyOf(id).trim() && states?.[id] === 'refused')
  const uncheckedName = providerChain.find((id) => id !== 'selfhosted' && !!keyOf(id).trim() && states?.[id] !== 'refused')
  /** Worth a try: it works, or the provider could not say. */
  const canTry = ready || (!!uncheckedName && unclear[uncheckedName] === keyOf(uncheckedName))
  const [hotkeys, setHotkeys] = useState<HotkeyStatus | null>(null)
  useEffect(() => {
    window.api.settings.hotkeyStatus().then(setHotkeys).catch(() => {})
    return window.api.settings.onHotkeysChanged(setHotkeys)
  }, [])
  // Otherwise the next save from this window would put the old choice back.
  useEffect(() => window.api.settings.onHotkeyMode?.(setHotkeyMode), [])
  const savedHotkey = dictationHotkey || 'Ctrl+Shift+Space'
  /** Null when no hotkey works at all. */
  const workingHotkey = hotkeys ? hotkeys.dictation.active : savedHotkey
  const trouble = hotkeyTrouble(hotkeys?.dictation, savedHotkey)
  const serverProblem = !ownServer ? null
    : askingServer ? { label: 'Checking server', detail: 'Asking your server whether it can turn speech into text.' }
      : serverAnswer ? { label: serverAnswer.late ? 'No answer yet' : 'Server not ready', detail: `${serverAnswer.message ?? ''} Open Providers.` }
        : { label: 'Server not checked', detail: 'It is not known yet whether your server works. Open Providers and press Check server.' }
  const problem: { label: string; detail: string; tab: TabId } | null = !ready
    ? serverProblem
      ? { ...serverProblem, tab: 'providers' }
    : refusedName
      ? { label: 'Key refused', detail: `${providerName(refusedName)} does not accept the key. Open Providers.`, tab: 'providers' }
      : uncheckedName
        ? { label: 'Key not checked', detail: `It is not known yet whether ${providerName(uncheckedName)} accepts the key. Open Providers and press Check key, or just dictate something.`, tab: 'providers' }
        : { label: 'Needs setup', detail: 'No provider can transcribe yet. Open Providers.', tab: 'providers' }
    : noMicrophone
      ? { label: 'No microphone', detail: 'No microphone found. Open Audio.', tab: 'audio' }
      : trouble
        ? { label: workingHotkey ? 'Check hotkey' : 'No hotkey', detail: `${trouble} Open Hotkeys.`, tab: 'hotkeys' }
        : null
  // Same rule as applyCleanup() in main/transcribe.ts: only then is every dictation cleaned up.
  const cleansUp = ready && cleanupAuto && cleanupMode !== 'off' && !undecidedAiServer({ aiProvider, aiBaseUrl, openaiApiKey: apiKey, aiServerKeyServer }) && (aiProvider === 'local' || [apiKey, anthropicApiKey, replicateApiKey].some((k) => !!k.trim()))
  // The first provider was set up just now, not in an earlier session.
  const [tryIt, setTryIt] = useState(false)
  const readyBefore = useRef<boolean | null>(null)
  useEffect(() => {
    if (loading || askingServer) return
    // Without an answer about the keys yet, only "there is no key at all" is certain.
    if (!states && canTry) return
    if (readyBefore.current === false && canTry) setTryIt(true)
    readyBefore.current = canTry
  }, [loading, states, canTry, askingServer])
  const [canStoreKeys, setCanStoreKeys] = useState(true)
  useEffect(() => {
    window.api.settings.keyStorageAvailable().then(setCanStoreKeys).catch(() => {})
  }, [])
  const keysNotStored = !canStoreKeys && Object.entries(credentials).some(([id, key]) => id !== 'selfhosted' && !!key?.trim())

  const hold = hotkeyMode === 'hold' && HOLD_WORKS && !isMediaKey(workingHotkey)
  const tryCard = tryIt && canTry ? <TryItCard hotkey={workingHotkey} hold={hold} noMicrophone={noMicrophone} onDone={() => setTryIt(false)} s={s} theme={theme} /> : null

  if (loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg }}>
        <TitleBar title="Whisperio Settings" />
        <div style={{ ...s.container, justifyContent: 'center', alignItems: 'center' }}>
          <p style={{ color: theme.textMuted }}>Loading...</p>
        </div>
      </div>
    )
  }

  if (loadError) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg }}>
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
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg }}>
      <TitleBar title={activeTab === 'recordings' ? 'Whisperio Recordings' : 'Whisperio Settings'} />

      <UpdateBanner state={updater} theme={theme} />

      {/* On every tab: without it the menu jumped under the cursor when Recordings opened. */}
      <StatusHeader
        dictationHotkey={workingHotkey}
        providerChain={providerChain.filter((id) => isSetUp({ providerChain: [id], credentials }))}
        cleanupEnabled={cleansUp}
        problem={problem}
        onFix={() => problem && setActiveTab(problem.tab)}
        theme={theme}
      />

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {/* Sidebar nav */}
        <nav style={s.sidebar} aria-label="Settings sections">
          <div style={s.sidebarLabel}>Settings</div>
          {/* In a low window the list scrolls, and the version below it stays whole. */}
          <div style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', margin: '0 -12px', padding: '0 12px' }}>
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
          </div>
          <button
            style={{
              ...s.versionBadge,
              flexShrink: 0,
              cursor: 'pointer',
              color: updater?.status === 'downloaded' ? theme.accentLight : theme.textMuted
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
                : updater?.status === 'not-available' && !updater.noFileForThisSystem ? theme.success : theme.textMuted
            }} />
            {(updater?.currentVersion ?? appVersion) ? `v${updater?.currentVersion ?? appVersion}` : ''}
            {updater?.status === 'downloaded' && ' · update ready'}
            {updater?.status === 'downloading' && ` · ${updater.percent ?? 0}%`}
          </button>
        </nav>

        {/* Content column */}
        <main aria-label={navGroups.flatMap((g) => g.tabs).find((t) => t.id === activeTab)?.label} style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          {activeTab === 'recordings' ? (
            <RecordingsView />
          ) : (
            <>
              <div style={s.scrollArea}>
                <div style={s.container}>
                  {settingsDamaged && (
                    <div role="alert" style={{ color: theme.danger, fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}>
                      The settings file was damaged or is missing, so these are the default settings. A damaged file is kept as a
                      copy. Nothing is sent to any provider until you check Providers and confirm.
                      <div style={{ marginTop: 8 }}>
                        <button onClick={() => void confirmSettings()} style={s.button as React.CSSProperties}>Use these settings</button>
                      </div>
                    </div>
                  )}
                  {activeTab === 'general' && tryCard}

                  {/* Somebody with an own server is past the first steps; the line at the top says what is wrong with it. */}
                  {activeTab === 'general' && !ready && !ownServer && (
                    <GetStartedCard
                      providerChain={providerChain}
                      credentials={credentials}
                      // A backup that has a key stays one. Providers without a key were never in use.
                      onPick={(id) => setProviderChain([id, ...providerChain.filter((p) => p !== id && (p === 'parakeet' || !!keyOf(p).trim()))])}
                      onKey={(id, key) => keySetters[id]?.(key)}
                      onKeyChecked={noteUnclear}
                      hotkey={workingHotkey}
                      hold={hold}
                      microphone={noMicrophone ? false : inputDevices.length > 0 || null}
                      onAllowMicrophone={deviceNamesHidden ? showDeviceNames : undefined}
                      onOpenProviders={() => setActiveTab('providers')}
                      onOpenHotkeys={() => setActiveTab('hotkeys')}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'general' && (
                    <GeneralTab
                      launchAtStartup={launchAtStartup}
                      notStarted={launchAtStartup && starts === false}
                      setLaunchAtStartup={(on) => { setLaunchAtStartup(on); setStartupAsked(true) }}
                      startupAsked={startupAsked}
                      oldCommandHotkey={!commandHotkeyAsked && commandHotkey === LEGACY_COMMAND_HOTKEY}
                      onOldCommandHotkey={(keep) => { if (!keep) setCommandHotkey(''); setCommandHotkeyAsked(true) }}
                      checkForUpdates={checkForUpdates}
                      setCheckForUpdates={setCheckForUpdates}
                      restoreClipboard={restoreClipboard}
                      lockTargetWindow={lockTargetWindow}
                      setLockTargetWindow={setLockTargetWindow}
                      dictateAlwaysSends={dictateAlwaysSends}
                      setDictateAlwaysSends={setDictateAlwaysSends}
                      livePaste={livePaste}
                      setLivePaste={setLivePaste}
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

                  {(activeTab === 'providers' || activeTab === 'ai' || activeTab === 'general') && keysUnreadable && (
                    <div role="alert" style={{ color: theme.danger, fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}>
                      Stored API keys cannot be read right now, so some fields are empty. Nothing was deleted. Try again, or type
                      a key to replace the stored one.
                      <div style={{ marginTop: 8 }}>
                        <button onClick={saveAndLoad} style={s.button as React.CSSProperties}>Try again</button>
                      </div>
                    </div>
                  )}
                  {activeTab === 'providers' && (
                    <ProvidersTab
                      credentials={credentials}
                      serverAnswer={serverAnswer}
                      onCheckServer={checkServer}
                      onKeyChecked={noteUnclear}
                      tryIt={tryCard}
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
                      sttApiKeyServer={sttApiKeyServer}
                      setSttApiKey={(key) => { setSttApiKey(key); setSttApiKeyServer(key ? serverOrigin(openaiBaseUrl) : '') }}
                      transcriptionLanguage={transcriptionLanguage}
                      setTranscriptionLanguage={setTranscriptionLanguage}
                      prompt={prompt}
                      setPrompt={setPrompt}
                      vocabulary={vocabulary}
                      setVocabulary={setVocabulary}
                      removedDefaultVocabulary={removedDefaultVocabulary}
                      setRemovedDefaultVocabulary={setRemovedDefaultVocabulary}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'ai' && (
                    <AiTextTab
                      cleanupEnabled={cleanupEnabled}
                      setCleanupEnabled={setCleanupEnabled}
                      cleanupMode={cleanupMode}
                      setCleanupMode={setCleanupMode}
                      cleanupAuto={cleanupAuto}
                      setCleanupAuto={setCleanupAuto}
                      cleanupTemplates={cleanupTemplates}
                      summaryWish={summaryWish}
                      setSummaryWish={setSummaryWish}
                      setCleanupTemplates={setCleanupTemplates}
                      aiProvider={aiProvider}
                      setAiProvider={setAiProvider}
                      aiBaseUrl={aiBaseUrl}
                      aiServerKey={aiServerKey}
                      aiServerKeyServer={aiServerKeyServer}
                      setAiServerKey={(key) => { setAiServerKey(key); setAiServerKeyServer(serverOrigin(aiBaseUrl)) }}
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
                      openaiApiKey={apiKey}
                      replicateApiKey={replicateApiKey}
                      setReplicateApiKey={setReplicateApiKey}
                      onOpenProviders={() => setActiveTab('providers')}
                      s={s}
                      theme={theme}
                    />
                  )}

                  {activeTab === 'snippets' && <SnippetsPanel snippets={snippets} setSnippets={setSnippets} s={s} theme={theme} />}

                  {activeTab === 'audio' && (
                    <AudioTab
                      inputDeviceId={inputDeviceId}
                      setInputDeviceId={setInputDeviceId}
                      saveRecordings={saveRecordings}
                      keepText={keepText}
                      setKeepText={setKeepText}
                      deleteAfterDays={deleteAfterDays}
                      setDeleteAfterDays={setDeleteAfterDays}
                      deleteAfterWhat={deleteAfterWhat}
                      setDeleteAfterWhat={setDeleteAfterWhat}
                      recordingSounds={recordingSounds}
                      setRecordingSounds={setRecordingSounds}
                      silenceGate={silenceGate}
                      setSilenceGate={setSilenceGate}
                      silenceGateThresholdDbfs={silenceGateThresholdDbfs}
                      setSilenceGateThresholdDbfs={setSilenceGateThresholdDbfs}
                      trimSilence={trimSilence}
                      stopAfterSilence={stopAfterSilence}
                      setStopAfterSilence={setStopAfterSilence}
                      setTrimSilence={setTrimSilence}
                      setSaveRecordings={setSaveRecordings}
                      inputDevices={inputDevices}
                      onShowDeviceNames={deviceNamesHidden ? showDeviceNames : undefined}
                      noMicrophone={noMicrophone}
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
                      setCommandHotkey={(v) => { setCommandHotkey(v); setCommandHotkeyAsked(true) }}
                      hotkeyMode={hotkeyMode}
                      setHotkeyMode={setHotkeyMode}
                      status={hotkeys}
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
                    <UpdatesTab automatic={checkForUpdates} state={updater} s={s} theme={theme} />
                  )}
                </div>
              </div>

              {/* Auto-save footer — settings persist on change */}
              <div style={s.saveBar}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  color: saveError || (keysRefused && !keysNotStored) ? theme.danger : keysNotStored ? theme.textSecondary : saved ? theme.success : theme.accent,
                  transition: 'color 0.2s'
                }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d={saveError || (keysRefused && !keysNotStored) ? 'M18 6 6 18M6 6l12 12' : 'M20 6L9 17l-5-5'} />
                  </svg>
                  <span role="status" style={{ fontSize: '12.5px', fontWeight: 600 }}>
                    {saveError ? 'Settings file is locked — changes not saved, try again' : keysNotStored ? 'Saved, except API keys: they are forgotten when you quit' : keysRefused ? 'An API key could not be changed for good. The text at the key says why' : saved ? 'Saved' : 'Changes save automatically'}
                  </span>
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
