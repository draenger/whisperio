import { useState, useEffect, useCallback, type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { CleanupPanel, type CleanupMode, type AiProvider, type CleanupTemplate } from './CleanupPanel'
import { ContextTonePanel, type ToneProfileId } from './ContextTonePanel'
import { SnippetsPanel, type SnippetEntry } from './SnippetsPanel'
import { ApiKeyField } from './ApiKeyField'
import { isSetUp } from './setupState'
import { makeStyles } from './styles'
import { CogIcon, SectionHeader } from './controls'
import { SelfhostedSettings, type ServerAnswer } from './SelfhostedSettings'
import { VocabularyEditor } from './VocabularyEditor'
import { OPENAI_STT_MODEL } from '../../../shared/openaiModels'
import { ExperimentalParakeetCard } from './ParakeetCard'

const ALL_PROVIDERS: { id: string; label: string; desc: string }[] = [
  { id: 'openai', label: 'OpenAI', desc: OPENAI_STT_MODEL },
  { id: 'elevenlabs', label: 'ElevenLabs', desc: 'Scribe v2' },
  { id: 'selfhosted', label: 'Local Model', desc: 'Offline, private' },
  { id: 'replicate', label: 'Replicate', desc: 'Cloud Whisper' },
  { id: 'groq', label: 'Groq', desc: 'Fast cloud Whisper' },
  { id: 'deepgram', label: 'Deepgram', desc: 'Nova' },
  { id: 'assemblyai', label: 'AssemblyAI', desc: 'Universal' },
  { id: 'mistral', label: 'Mistral', desc: 'Voxtral' },
  // EXPERIMENTAL: only listed when settings.experimentalParakeet is on.
  { id: 'parakeet', label: 'Parakeet (experimental)', desc: 'On-device, offline' }
]

export function ProvidersTab({
  credentials,
  onKeyChecked,
  providerChain, setProviderChain, tryIt,
  apiKey, setApiKey,
  openaiBaseUrl, setOpenaiBaseUrl,
  whisperModel, setWhisperModel,
  elevenlabsApiKey, setElevenlabsApiKey,
  replicateApiKey, setReplicateApiKey,
  sttReplicateModel, setSttReplicateModel,
  groqApiKey, setGroqApiKey,
  deepgramApiKey, setDeepgramApiKey,
  assemblyaiApiKey, setAssemblyaiApiKey,
  mistralApiKey, setMistralApiKey,
  sttApiKey, sttApiKeyServer, setSttApiKey,
  transcriptionLanguage, setTranscriptionLanguage,
  prompt, setPrompt,
  vocabulary, setVocabulary,
  removedDefaultVocabulary, setRemovedDefaultVocabulary,
  cleanupEnabled, setCleanupEnabled,
  cleanupMode, setCleanupMode,
  cleanupAuto, setCleanupAuto,
  serverAnswer, onCheckServer,
  cleanupTemplates, setCleanupTemplates,
  summaryWish, setSummaryWish,
  aiProvider, setAiProvider,
  aiBaseUrl, setAiBaseUrl,
  aiServerKey, aiServerKeyServer, setAiServerKey,
  aiModel, setAiModel,
  anthropicApiKey, setAnthropicApiKey,
  contextAwareTone, setContextAwareTone,
  toneMap, setToneMap,
  windowTitlePermissionEnabled, setWindowTitlePermissionEnabled,
  snippets, setSnippets,
  s, theme
}: {
  /** Provider id -> its key, or the server address for the local model. */
  credentials: Record<string, string>
  onKeyChecked: (provider: string, key: string, ok: boolean | null) => void
  providerChain: string[]
  /** Shown under the key once it can be tried. */
  tryIt?: ReactElement | null
  setProviderChain: (v: string[] | ((now: string[]) => string[])) => void
  apiKey: string
  setApiKey: (v: string) => void
  openaiBaseUrl: string
  setOpenaiBaseUrl: (v: string) => void
  whisperModel: string
  setWhisperModel: (v: string) => void
  elevenlabsApiKey: string
  setElevenlabsApiKey: (v: string) => void
  /** Shared with the AI Cleanup Replicate provider (CleanupPanel) — one key, both uses. */
  replicateApiKey: string
  setReplicateApiKey: (v: string) => void
  sttReplicateModel: string
  setSttReplicateModel: (v: string) => void
  groqApiKey: string
  setGroqApiKey: (v: string) => void
  deepgramApiKey: string
  setDeepgramApiKey: (v: string) => void
  assemblyaiApiKey: string
  setAssemblyaiApiKey: (v: string) => void
  mistralApiKey: string
  setMistralApiKey: (v: string) => void
  /** Bearer token for a private/self-hosted STT server (empty = no Authorization header, today's behavior). */
  sttApiKey: string
  sttApiKeyServer: string
  setSttApiKey: (v: string) => void
  transcriptionLanguage: string
  setTranscriptionLanguage: (v: string) => void
  prompt: string
  setPrompt: (v: string) => void
  vocabulary: string
  setVocabulary: (v: string) => void
  removedDefaultVocabulary: string[]
  setRemovedDefaultVocabulary: (v: string[]) => void
  cleanupEnabled: boolean
  setCleanupEnabled: (v: boolean) => void
  cleanupMode: CleanupMode
  setCleanupMode: (v: CleanupMode) => void
  cleanupAuto: boolean
  setCleanupAuto: (v: boolean) => void
  serverAnswer?: ServerAnswer | null
  onCheckServer?: (address: string, model?: string) => void
  summaryWish: string
  setSummaryWish: (v: string) => void
  cleanupTemplates: CleanupTemplate[]
  setCleanupTemplates: (v: CleanupTemplate[]) => void
  aiProvider: AiProvider
  setAiProvider: (v: AiProvider) => void
  aiBaseUrl: string
  aiServerKey: string
  aiServerKeyServer: string
  setAiServerKey: (key: string) => void
  setAiBaseUrl: (v: string) => void
  aiModel: string
  setAiModel: (v: string) => void
  anthropicApiKey: string
  setAnthropicApiKey: (v: string) => void
  contextAwareTone: boolean
  setContextAwareTone: (v: boolean) => void
  toneMap: Record<string, ToneProfileId>
  setToneMap: (v: Record<string, ToneProfileId>) => void
  windowTitlePermissionEnabled: boolean
  setWindowTitlePermissionEnabled: (v: boolean) => void
  snippets: SnippetEntry[]
  setSnippets: (v: SnippetEntry[]) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const lacksKey = (id: string): boolean => !isSetUp({ providerChain: [id], credentials })
  // With nothing set up yet, the key field is what the user came here for.
  const [expandedProvider, setExpandedProvider] = useState<string | null>(() =>
    isSetUp({ providerChain, credentials }) ? null : providerChain[0] ?? null
  )
  const [parakeetOn, setParakeetOn] = useState(false)
  // Release builds do not ship the native addon: no card, no provider, a stale flag stays OFF.
  const [parakeetAvailable, setParakeetAvailable] = useState(false)
  useEffect(() => {
    window.api.parakeet
      .status()
      .then((st) => {
        setParakeetAvailable(st.runtimeInstalled === true)
        if (st.runtimeInstalled === true) {
          return window.api.settings.load().then((cfg) => setParakeetOn(cfg.experimentalParakeet === true))
        }
        return undefined
      })
      .catch(() => {})
  }, [])

  /** The user tried to turn off the only provider that is on. */
  const [lastOne, setLastOne] = useState<string | null>(null)
  useEffect(() => setLastOne(null), [providerChain])
  const toggleProvider = useCallback((id: string) => {
    if (providerChain.includes(id)) {
      if (providerChain.length <= 1) return setLastOne(id)
      setProviderChain(providerChain.filter((p) => p !== id))
      if (expandedProvider === id) setExpandedProvider(null)
    } else {
      setProviderChain([...providerChain, id])
      if (lacksKey(id)) setExpandedProvider(id)
    }
  }, [providerChain, setProviderChain, expandedProvider, credentials])

  const moveProvider = useCallback((id: string, dir: -1 | 1) => {
    const idx = providerChain.indexOf(id)
    if (idx < 0) return
    const newIdx = idx + dir
    if (newIdx < 0 || newIdx >= providerChain.length) return
    const next = [...providerChain]
    next[idx] = next[newIdx]
    next[newIdx] = id
    setProviderChain(next)
  }, [providerChain, setProviderChain])

  // Build ordered list: enabled providers first (in chain order), then disabled
  const visibleProviders = ALL_PROVIDERS.filter((p) => p.id !== 'parakeet' || parakeetOn)
  const orderedProviders = [
    ...providerChain.map((id) => visibleProviders.find((p) => p.id === id)!).filter(Boolean),
    ...visibleProviders.filter((p) => !providerChain.includes(p.id))
  ]

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Speech to text" s={s} theme={theme} />
        <span style={s.hint}>The first provider is used. If it fails, the next one takes over. Change the order with the arrows.</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '10px' }}>
          {orderedProviders.map((provider) => {
            const enabled = providerChain.includes(provider.id)
            const idx = providerChain.indexOf(provider.id)
            const expanded = expandedProvider === provider.id
            const primary = enabled && idx === 0

            return (
              <div key={provider.id}>
                {/* Provider row */}
                <div style={{
                  display: 'flex',
                  flexWrap: 'wrap', // with big text in a narrow window the buttons go below the name
                  alignItems: 'center',
                  gap: '4px 8px',
                  padding: '8px 10px',
                  borderRadius: expanded ? '8px 8px 0 0' : '8px',
                  background: enabled ? (primary ? `rgba(${theme.accentRgb}, 0.06)` : theme.inputBg) : 'transparent',
                  borderStyle: 'solid',
                  borderWidth: '1px',
                  borderColor: enabled ? (primary ? tint(theme.accent, 31) : theme.inputBorder) : tint(theme.border, 19),
                  transition: 'background 0.15s'
                }}>
                  {/* Rank */}
                  <div style={{
                    width: '20px', height: '20px', borderRadius: '5px',
                    background: enabled ? (primary ? theme.accent : theme.bgTertiary) : 'transparent',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '10px', fontWeight: 700,
                    color: primary ? theme.accentInk : theme.textMuted,
                    flexShrink: 0
                  }}>
                    {enabled ? idx + 1 : ''}
                  </div>

                  {/* Name + desc */}
                  <div style={{ flex: '1 1 110px', minWidth: 0 }}>
                    <span style={{ fontSize: '13px', fontWeight: enabled ? 600 : 500, color: enabled ? theme.text : theme.textSecondary }}>{provider.label}</span>
                    <span style={{ fontSize: '11px', color: theme.textMuted, marginLeft: '8px' }}>{provider.desc}</span>
                    {primary && (
                      <span style={{
                        fontFamily: 'var(--wsp-font-mono)', fontSize: '10px', fontWeight: 700,
                        letterSpacing: '0.1em', textTransform: 'uppercase', color: theme.accentLight, marginLeft: '8px'
                      }}>First</span>
                    )}
                  </div>

                  {/* Arrows */}
                  {enabled && providerChain.length > 1 && (
                    <div style={{ display: 'flex', gap: '1px', flexShrink: 0 }}>
                      <button aria-label={`Move ${provider.label} up`} onClick={() => moveProvider(provider.id, -1)} disabled={idx === 0}
                        style={{ background: 'transparent', border: 'none', cursor: idx === 0 ? 'default' : 'pointer', color: idx === 0 ? theme.border : theme.textMuted, fontSize: '10px', width: '24px', height: '24px', padding: 0, fontFamily: 'var(--wsp-font-sans)' }}>▲</button>
                      <button aria-label={`Move ${provider.label} down`} onClick={() => moveProvider(provider.id, 1)} disabled={idx === providerChain.length - 1}
                        style={{ background: 'transparent', border: 'none', cursor: idx === providerChain.length - 1 ? 'default' : 'pointer', color: idx === providerChain.length - 1 ? theme.border : theme.textMuted, fontSize: '10px', width: '24px', height: '24px', padding: 0, fontFamily: 'var(--wsp-font-sans)' }}>▼</button>
                    </div>
                  )}

                  {enabled && !expanded && lacksKey(provider.id) && (
                    <button onClick={() => setExpandedProvider(provider.id)}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: theme.accentLight, fontSize: '12px', fontWeight: 600, height: '24px', padding: '0 4px', whiteSpace: 'nowrap' }}>
                      {provider.id === 'selfhosted' ? 'Set up' : 'Add key'}
                    </button>
                  )}

                  {/* Cog */}
                  {enabled && (
                    <button onClick={() => setExpandedProvider(expanded ? null : provider.id)}
                      aria-label={`${provider.label} settings`} aria-expanded={expanded} title={`${provider.label} settings`}
                      style={{
                        background: 'transparent', border: 'none', cursor: 'pointer', color: expanded ? theme.accent : theme.textMuted,
                        padding: '5px', borderRadius: '4px', display: 'flex',
                        transform: expanded ? 'rotate(45deg)' : 'none',
                        transition: 'color 0.15s, transform 0.15s'
                      }}>
                      <CogIcon size={14} />
                    </button>
                  )}

                  {/* On/Off */}
                  <button onClick={() => toggleProvider(provider.id)}
                    role="switch" aria-checked={enabled} aria-label={`Use ${provider.label}`}
                    style={{
                      background: enabled ? theme.accent : theme.bgTertiary,
                      border: `1px solid ${enabled ? theme.accent : theme.border}`,
                      borderRadius: '5px', padding: '4px 9px', fontSize: '11px', fontWeight: 600, minWidth: '34px',
                      color: enabled ? theme.accentInk : theme.textMuted, cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)', flexShrink: 0
                    }}>{enabled ? 'On' : 'Off'}</button>
                </div>

                {lastOne === provider.id && (
                  <span role="status" style={{ ...s.hint, display: 'block', padding: '6px 10px' }}>
                    One provider has to stay on. Turn on another one first.
                  </span>
                )}

                {/* Expanded settings */}
                {expanded && enabled && (
                  <div style={{
                    padding: '12px 14px',
                    background: theme.inputBg,
                    border: `1px solid ${theme.inputBorder}`,
                    borderTop: 'none',
                    borderRadius: '0 0 8px 8px',
                    display: 'flex', flexDirection: 'column', gap: '8px'
                  }}>
                    {provider.id === 'openai' && (
                      <>
                        <ApiKeyField check="openai" onChecked={(key, ok) => onKeyChecked("openai", key, ok)} provider="OpenAI" value={apiKey} onChange={setApiKey} placeholder="sk-..." s={s} />
                        <label htmlFor="transcription-prompt" style={{ ...s.label, marginTop: '8px' }}>Names and words OpenAI should know</label>
                        <textarea id="transcription-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} style={s.textarea} />
                      </>
                    )}
                    {provider.id === 'elevenlabs' && (
                      <>
                        <ApiKeyField check="elevenlabs" onChecked={(key, ok) => onKeyChecked("elevenlabs", key, ok)} provider="ElevenLabs" value={elevenlabsApiKey} onChange={setElevenlabsApiKey} placeholder="xi-..." s={s} />
                      </>
                    )}
                    {provider.id === 'selfhosted' && (
                      <SelfhostedSettings
                        openaiBaseUrl={openaiBaseUrl}
                        setOpenaiBaseUrl={setOpenaiBaseUrl}
                        whisperModel={whisperModel}
                        setWhisperModel={setWhisperModel}
                        sttApiKey={sttApiKey}
                        sttApiKeyServer={sttApiKeyServer}
                        setSttApiKey={setSttApiKey}
                        onServerStarted={(address, model) => {
                          setProviderChain((now) => (now.includes('selfhosted') ? now : [...now, 'selfhosted']))
                          onCheckServer?.(address, model)
                        }}
                        answer={serverAnswer}
                        onCheck={onCheckServer}
                        s={s}
                        theme={theme}
                      />
                    )}
                    {provider.id === 'replicate' && (
                      <>
                        <ApiKeyField check="replicate" onChecked={(key, ok) => onKeyChecked("replicate", key, ok)} provider="Replicate" value={replicateApiKey} onChange={setReplicateApiKey} placeholder="r8_..." hint="Also used by AI Cleanup below, if you choose Replicate there." s={s} />
                        <label htmlFor="replicate-stt-model" style={{ ...s.label, marginTop: '8px' }}>Model</label>
                        <input id="replicate-stt-model"
                          type="text"
                          value={sttReplicateModel}
                          onChange={(e) => setSttReplicateModel(e.target.value)}
                          placeholder="openai/whisper"
                          style={s.input}
                        />
                        <span style={s.hint}>Any Replicate speech-to-text model, as owner/name. If empty: openai/whisper.</span>
                      </>
                    )}
                    {provider.id === 'groq' && (
                      <>
                        <ApiKeyField check="groq" onChecked={(key, ok) => onKeyChecked("groq", key, ok)} provider="Groq" value={groqApiKey} onChange={setGroqApiKey} placeholder="gsk_..." s={s} />
                      </>
                    )}
                    {provider.id === 'deepgram' && (
                      <>
                        <ApiKeyField check="deepgram" onChecked={(key, ok) => onKeyChecked("deepgram", key, ok)} provider="Deepgram" value={deepgramApiKey} onChange={setDeepgramApiKey} placeholder="dg_..." s={s} />
                      </>
                    )}
                    {provider.id === 'assemblyai' && (
                      <>
                        <ApiKeyField check="assemblyai" onChecked={(key, ok) => onKeyChecked("assemblyai", key, ok)} provider="AssemblyAI" value={assemblyaiApiKey} onChange={setAssemblyaiApiKey} placeholder="aai_..." s={s} />
                      </>
                    )}
                    {provider.id === 'mistral' && (
                      <>
                        <ApiKeyField check="mistral" onChecked={(key, ok) => onKeyChecked("mistral", key, ok)} provider="Mistral" value={mistralApiKey} onChange={setMistralApiKey} placeholder="api key..." s={s} />
                      </>
                    )}
                    {tryIt}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div style={s.card}>
        <SectionHeader title="Language" s={s} theme={theme} />
        <select aria-label="Language you speak" value={transcriptionLanguage} onChange={(e) => setTranscriptionLanguage(e.target.value)} style={s.select}>
          <option value="auto">Auto-detect</option>
          <option value="en">English</option>
          <option value="pl">Polish</option>
          <option value="de">German</option>
          <option value="fr">French</option>
          <option value="es">Spanish</option>
          <option value="it">Italian</option>
          <option value="pt">Portuguese</option>
          <option value="nl">Dutch</option>
          <option value="ja">Japanese</option>
          <option value="ko">Korean</option>
          <option value="zh">Chinese</option>
          <option value="ru">Russian</option>
          <option value="uk">Ukrainian</option>
          <option value="cs">Czech</option>
          <option value="sv">Swedish</option>
          <option value="da">Danish</option>
          <option value="fi">Finnish</option>
          <option value="no">Norwegian</option>
          <option value="tr">Turkish</option>
          <option value="ar">Arabic</option>
          <option value="hi">Hindi</option>
        </select>
        <span style={s.hint}>If you always speak one language, choose it: fewer words come out wrong.</span>
      </div>

      <CleanupPanel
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
        openaiApiKey={apiKey}
        aiServerKey={aiServerKey}
        aiServerKeyServer={aiServerKeyServer}
        setAiServerKey={setAiServerKey}
        setAiBaseUrl={setAiBaseUrl}
        aiModel={aiModel}
        setAiModel={setAiModel}
        anthropicApiKey={anthropicApiKey}
        setAnthropicApiKey={setAnthropicApiKey}
        replicateApiKey={replicateApiKey}
        setReplicateApiKey={setReplicateApiKey}
        s={s}
        theme={theme}
      />

      <ContextTonePanel
        contextAwareTone={contextAwareTone}
        setContextAwareTone={setContextAwareTone}
        toneMap={toneMap}
        setToneMap={setToneMap}
        windowTitlePermissionEnabled={windowTitlePermissionEnabled}
        setWindowTitlePermissionEnabled={setWindowTitlePermissionEnabled}
        s={s}
        theme={theme}
      />

      <SnippetsPanel snippets={snippets} setSnippets={setSnippets} s={s} theme={theme} />

      <div style={s.card}>
        <SectionHeader title="Vocabulary" s={s} theme={theme} />
        <VocabularyEditor
          vocabulary={vocabulary}
          setVocabulary={setVocabulary}
          removedDefaultVocabulary={removedDefaultVocabulary}
          setRemovedDefaultVocabulary={setRemovedDefaultVocabulary}
          s={s}
          theme={theme}
        />
      </div>
      {parakeetAvailable && <ExperimentalParakeetCard enabled={parakeetOn} onEnabledChange={(v) => { setParakeetOn(v); if (!v) { const c = providerChain.filter((p) => p !== 'parakeet'); setProviderChain(c.length ? c : ['openai']) } }} s={s} theme={theme} />}
    </>
  )
}
