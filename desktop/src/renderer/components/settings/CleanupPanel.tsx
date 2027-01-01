import { useMemo, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { Fold, ToggleRow, Segmented, SectionHeader } from './controls'
import { ModelPicker } from './ModelPicker'
import { ApiKeyField } from './ApiKeyField'
import type { CleanupTemplate } from '../../../shared/cleanupTemplates'
import { CleanupTemplatesEditor } from './CleanupTemplatesEditor'
import { aiRecipient, aiServerKeyFor, hostOf, ownAiServer, undecidedAiServer } from '../../../shared/aiServer'
import { isOnDeviceBaseUrl, isPrivateBaseUrl } from '../../../shared/onDevice'

/*
 * AI Cleanup panel (desktop v1.4 cleanup line).
 *
 * KONTRAKT: the settings keys this panel reads/writes — cleanupEnabled,
 * cleanupMode, aiProvider, aiBaseUrl, aiModel, anthropicApiKey — are owned by
 * the parallel "A-core" package (settingsManager.ts / preload). This file
 * only defines the UI-facing types for them (below); SettingsForm.tsx is the
 * single place that reconciles them against the real AppSettings shape once
 * A-core's types land (see the CleanupSettings cast there).
 *
 * Note this panel's CleanupMode ('off' | 'light' | 'full') is intentionally
 * a superset of src/main/llm/prompts.ts's CleanupMode ('full' | 'light') —
 * 'off' here just means cleanupEnabled's effect, i.e. "don't call the LLM at
 * all", so it never reaches the prompt builder. The two types don't need to
 * match; they describe different layers (UI toggle vs. prompt shape).
 *
 * AiProvider similarly is a UI-local superset of settingsManager.ts's own
 * `AiProvider` export (still 'openai' | 'anthropic' | 'local' as of this
 * writing) — 'replicate' lands here first (v1.5 PACZKA UI) ahead of the
 * parallel LLM+ package's settingsManager/preload update landing the same
 * value on their side. SettingsForm.tsx's save path documents the one cast
 * this temporarily requires.
 */
export type CleanupMode = 'off' | 'light' | 'full'
export type AiProvider = 'openai' | 'anthropic' | 'replicate' | 'local'

export type { CleanupTemplate }

/** Minimal shape of SettingsForm's `makeStyles(theme)` output this panel touches.
 * Kept as a narrow local type (rather than importing `makeStyles` itself) so this
 * file only takes on a *value* import from SettingsForm (ToggleRow/Segmented) — the
 * styles object is passed in structurally, no extra coupling needed for its type. */
export interface SettingsStyles {
  card: CSSProperties
  button: CSSProperties
  cardTitle: CSSProperties
  label: CSSProperties
  input: CSSProperties
  select: CSSProperties
  hint: CSSProperties
  textarea: CSSProperties
}

const CLEANUP_MODE_OPTIONS: { value: CleanupMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'light', label: 'Light' },
  { value: 'full', label: 'Full' }
]

// Kept in sync with the rule set in src/main/llm/prompts.ts (CLEANUP_RULES /
// RULE_INDEXES_BY_MODE) — light = fillers + punctuation, full additionally
// resolves self-corrections and tone.
const CLEANUP_MODE_HINTS: Record<CleanupMode, string> = {
  off: 'Your words stay as they were heard.',
  light: 'Removes filler words and hesitations, and fixes punctuation.',
  full: 'The same, and also drops what you corrected while speaking and evens out the tone.'
}

const AI_PROVIDER_OPTIONS: { value: AiProvider; label: string }[] = [
  { value: 'openai', label: 'OpenAI (cloud)' },
  { value: 'anthropic', label: 'Anthropic (cloud)' },
  { value: 'replicate', label: 'Replicate (cloud)' },
  { value: 'local', label: 'Local (on-device)' }
]

/** Quiet green "on-device" badge — ported from docs/design/wz-overlay.jsx's
 * OvlOnDevice, using the --wsp-ondevice-* tokens (no hardcoded hex). Exported
 * so the Usage panel (UsagePanel.tsx) can reuse it for free/local rows
 * instead of forking a second copy. */
export function OnDeviceBadge(): ReactElement {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        fontFamily: 'var(--wsp-font-mono)',
        fontSize: '10px',
        fontWeight: 600,
        letterSpacing: '0.06em',
        color: 'var(--wsp-ondevice-fg)',
        padding: '3px 8px',
        borderRadius: 'var(--wsp-radius-pill)',
        background: 'var(--wsp-ondevice-bg)',
        border: '1px solid var(--wsp-ondevice-border)',
        flexShrink: 0,
        whiteSpace: 'nowrap'
      }}
      data-testid="ondevice-badge"
    >
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      on-device
    </span>
  )
}

export interface CleanupPanelProps {
  cleanupEnabled: boolean
  setCleanupEnabled: (v: boolean) => void
  cleanupMode: CleanupMode
  setCleanupMode: (v: CleanupMode) => void
  /**
   * ROUGH-FIRST UX (v1.4 PR2): whether cleanup runs automatically right after
   * dictation, before paste. Optional + defaulted below (to `false`/no-op) so
   * this component keeps compiling and rendering correctly against callers
   * that haven't been updated to thread this state through yet — same
   * cross-package handoff contract as the KONTRAKT note above for
   * cleanupEnabled/cleanupMode when those first landed. SettingsForm.tsx
   * needs a follow-up pass to actually pass these two props (and the
   * template ones below) for the auto-toggle/template editor to do anything
   * in the real settings screen.
   */
  cleanupAuto?: boolean
  setCleanupAuto?: (v: boolean) => void
  /** On-demand "format to X" presets (RecordingsPanel's Clean up menu),
   * editable here. Same optional/defaulted handoff as cleanupAuto above. */
  cleanupTemplates?: CleanupTemplate[]
  setCleanupTemplates?: (v: CleanupTemplate[]) => void
  /** What the summary of a day or a week should say. Empty = the built-in instruction. */
  summaryWish?: string
  setSummaryWish?: (v: string) => void
  aiProvider: AiProvider
  setAiProvider: (v: AiProvider) => void
  aiBaseUrl: string
  setAiBaseUrl: (v: string) => void
  /** Whether there is an OpenAI key, which another server must not get by itself. */
  openaiApiKey: string
  aiServerKey: string
  aiServerKeyServer: string
  /** Ties the key to the server at aiBaseUrl; an empty one means "without a key". */
  setAiServerKey: (key: string) => void
  aiModel: string
  setAiModel: (v: string) => void
  anthropicApiKey: string
  setAnthropicApiKey: (v: string) => void
  /**
   * Shared with the STT Replicate chain entry (ProvidersTab) — settingsManager.ts
   * stores this under one `replicateApiKey` key, not a separate LLM-only one,
   * so the same value/setter is threaded into both places. See the KONTRAKT
   * note at the top of this file.
   */
  replicateApiKey: string
  /** To the page where the OpenAI key is entered. */
  onOpenProviders?: () => void
  setReplicateApiKey: (v: string) => void
  s: SettingsStyles
  theme: Theme
}

/**
 * "AI Cleanup" section — supersedes the old inline "AI vocabulary correction"
 * toggle that used to live under the OpenAI provider's expanded settings
 * (SettingsForm.tsx's ProvidersTab still round-trips that legacy
 * `aiPostProcessing` key via load/save so existing installs don't lose it,
 * it's just no longer surfaced here).
 *
 * ROUGH-FIRST UX (v1.4 PR2): `cleanupEnabled` now only gates whether the
 * on-demand "Clean up" action (RecordingsPanel) is available at all — it no
 * longer implies cleanup runs automatically. `cleanupAuto` is the separate,
 * default-OFF opt-in for that: by default the raw transcript pastes
 * instantly and cleanup becomes something you ask for afterward.
 *
 * Fail-soft is a hard invariant: if the configured AI provider can't be
 * reached, the raw transcription is pasted — this panel never blocks
 * dictation on an LLM call succeeding, and says so under the section.
 */
export function CleanupPanel({
  cleanupEnabled, setCleanupEnabled,
  cleanupMode, setCleanupMode,
  cleanupAuto = false, setCleanupAuto,
  cleanupTemplates = [], setCleanupTemplates,
  summaryWish = '', setSummaryWish,
  aiProvider, setAiProvider,
  aiBaseUrl, setAiBaseUrl,
  openaiApiKey, aiServerKey, aiServerKeyServer, setAiServerKey,
  aiModel, setAiModel,
  anthropicApiKey, setAnthropicApiKey,
  replicateApiKey, setReplicateApiKey,
  onOpenProviders,
  s, theme
}: CleanupPanelProps): ReactElement {
  const onDevice = useMemo(() => isOnDeviceBaseUrl(aiBaseUrl), [aiBaseUrl])
  const ai = { aiProvider, aiBaseUrl, openaiApiKey, aiServerKey, aiServerKeyServer }
  const ownServer = ownAiServer(ai)
  const undecided = undecidedAiServer(ai)

  return (
    <div style={s.card}>
      <SectionHeader title="AI Cleanup" s={s} theme={theme} />

      <ToggleRow
        label="Enable AI cleanup"
        description="Lets an AI model tidy up your text: a Clean up button for recordings, and the options below."
        checked={cleanupEnabled}
        onChange={setCleanupEnabled}
        theme={theme}
      />

      {cleanupEnabled && (
        <>
          <ToggleRow
            label="Clean up automatically after dictation"
            description="Off: your words are pasted at once, as they were heard. On: they are tidied up first, which takes a moment longer."
            checked={cleanupAuto}
            onChange={(v) => setCleanupAuto?.(v)}
            theme={theme}
          />

          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
            <div style={{ flex: 1, minWidth: 120 }}>
              <div style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>Cleanup level</div>
              <div style={{ fontSize: '12.5px', color: theme.textMuted, marginTop: '2px' }}>
                {CLEANUP_MODE_HINTS[cleanupMode]}
              </div>
            </div>
            <Segmented options={CLEANUP_MODE_OPTIONS} value={cleanupMode} onChange={setCleanupMode} theme={theme} />
          </div>

          <CleanupTemplatesEditor
            templates={cleanupTemplates}
            setTemplates={(v) => setCleanupTemplates?.(v)}
            goesTo={undecided ? '' : aiRecipient(ai).name}
            s={s}
            theme={theme}
          />

          <Fold title="Summaries" note={summaryWish.trim() ? 'your own instruction' : 'the built-in instruction'} theme={theme}>
            <label htmlFor="summary-wish" style={s.label}>What should the summary of a day or a week say?</label>
            <textarea
              id="summary-wish"
              value={summaryWish}
              onChange={(e) => setSummaryWish?.(e.target.value)}
              maxLength={2000}
              rows={3}
              placeholder="What it was about, the decisions, and what is left to do, as a list."
              style={{ ...s.input, resize: 'vertical', fontFamily: 'inherit' }}
            />
            <span style={s.hint}>Leave it empty for the built-in instruction. It goes to your AI provider together with the text.</span>
            {summaryWish && <button type="button" onClick={() => setSummaryWish?.('')} style={{ ...s.button, alignSelf: 'flex-start' }}>Use the built-in instruction</button>}
          </Fold>

          <div
            style={{
              marginTop: '4px',
              paddingTop: '14px',
              borderTop: `1px solid ${theme.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <label htmlFor="ai-provider" style={s.label}>AI Provider</label>
            <select id="ai-provider"
              value={aiProvider}
              onChange={(e) => setAiProvider(e.target.value as AiProvider)}
              style={s.select}
            >
              {AI_PROVIDER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>

            {/* A cloud provider needs no address. One that was entered earlier stays visible, because it is used. */}
            {(aiProvider === 'local' || aiBaseUrl.trim()) && (
              <>
                <label htmlFor="ai-base-url" style={{ ...s.label, marginTop: '8px' }}>Server address</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input id="ai-base-url"
                    type="text"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    style={s.input}
                  />
                  {onDevice && <OnDeviceBadge />}
                </div>
                <span style={s.hint}>
                  For Ollama on this computer: http://127.0.0.1:11434. A server on the internet needs an https:// address.
                </span>
                {ownServer && (
                  <ApiKeyField
                    label="Server key (optional)"
                    provider="AI server"
                    value={aiServerKeyFor(ai)}
                    onChange={setAiServerKey}
                    placeholder="Only if this server needs one"
                    hint={aiServerKey && !aiServerKeyFor(ai) ? `The saved key is for ${hostOf(aiServerKeyServer) || 'another server'} and is not sent here.` : undefined}
                    first={false}
                    s={s}
                  />
                )}
                {undecided && (
                  <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', borderRadius: '8px', border: `1px solid ${theme.border}`, background: theme.bgTertiary }}>
                    <span style={{ fontSize: '13px', lineHeight: 1.5, color: theme.text }}>
                      Nothing is sent to {hostOf(undecided)} until you choose: your OpenAI key is meant for OpenAI only.
                    </span>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button type="button" onClick={() => setAiServerKey(openaiApiKey)} style={s.button}>Use this key also for {hostOf(undecided)}</button>
                      <button type="button" onClick={() => setAiServerKey('')} style={s.button}>Use it without a key</button>
                    </div>
                  </div>
                )}
              </>
            )}

            <div style={{ ...s.label, marginTop: '8px' }}>AI Model</div>
            <ModelPicker
              aiProvider={aiProvider}
              aiModel={aiModel}
              setAiModel={setAiModel}
              ownServer={isPrivateBaseUrl(aiBaseUrl)}
              s={s}
              theme={theme}
            />

            {aiProvider === 'openai' && !ownServer && (
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <span style={s.hint}>{openaiApiKey.trim() ? 'Uses your OpenAI key from Providers.' : 'There is no OpenAI key yet. It is entered in Providers, once for speech and text.'}</span>
                {!openaiApiKey.trim() && <button type="button" onClick={onOpenProviders} style={s.button}>Open Providers</button>}
              </div>
            )}

            {aiProvider === 'anthropic' && (
              <ApiKeyField
                label="Anthropic API Key"
                provider="Anthropic"
                value={anthropicApiKey}
                onChange={setAnthropicApiKey}
                placeholder="sk-ant-..."
                first={false}
                s={s}
              />
            )}

            {aiProvider === 'replicate' && (
              <ApiKeyField
                label="Replicate API Key"
                provider="Replicate"
                value={replicateApiKey}
                onChange={setReplicateApiKey}
                placeholder="r8_..."
                hint="The same key as in Providers."
                first={false}
                s={s}
              />
            )}
          </div>
        </>
      )}

      <span style={{ ...s.hint, fontStyle: 'italic' }}>
        If the AI provider does not answer, your words are pasted as they were heard.
      </span>
    </div>
  )
}
