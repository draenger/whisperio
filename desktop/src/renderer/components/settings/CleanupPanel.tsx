import { useMemo, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { ToggleRow, Segmented, SectionHeader } from './controls'
import { ModelPicker } from './ModelPicker'
import { ApiKeyField } from './ApiKeyField'
import { aiServerKeyFor, hostOf, ownAiServer, undecidedAiServer } from '../../../shared/aiServer'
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

/** UI-facing mirror of settingsManager.ts's CleanupTemplate — same three
 * fields, kept as its own local type for the same reason CleanupMode above
 * is: this file only takes a *value* import from SettingsForm, never a type
 * import from main-process code (different electron-vite build target). */
export interface CleanupTemplate {
  id: string
  name: string
  prompt: string
}

/** Minimal shape of SettingsForm's `makeStyles(theme)` output this panel touches.
 * Kept as a narrow local type (rather than importing `makeStyles` itself) so this
 * file only takes on a *value* import from SettingsForm (ToggleRow/Segmented) — the
 * styles object is passed in structurally, no extra coupling needed for its type. */
interface SettingsStyles {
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
  aiProvider, setAiProvider,
  aiBaseUrl, setAiBaseUrl,
  openaiApiKey, aiServerKey, aiServerKeyServer, setAiServerKey,
  aiModel, setAiModel,
  anthropicApiKey, setAnthropicApiKey,
  replicateApiKey, setReplicateApiKey,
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

          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{ flex: 1 }}>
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
            s={s}
            theme={theme}
          />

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
                hint="The same key as in the provider list above."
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

function newTemplateId(): string {
  // crypto.randomUUID is available in every Electron renderer (Chromium-backed
  // window.crypto) — no fallback needed, unlike the Node-only fallbacks main-
  // process code sometimes needs for older runtimes.
  return `custom-${crypto.randomUUID()}`
}

/**
 * Editable list of on-demand cleanup templates (RecordingsPanel's Clean up
 * menu). Deliberately simple — name + prompt fields and add/remove, same
 * "flat list, no drag-reorder, no validation beyond non-empty" spirit as
 * SettingsForm.tsx's VocabularyEditor for custom terms — this is a rough-first
 * feature, not a template marketplace. Fully controlled: no internal list
 * state, every edit goes straight through `setTemplates`.
 */
function CleanupTemplatesEditor({
  templates, setTemplates, s, theme
}: {
  templates: CleanupTemplate[]
  setTemplates: (v: CleanupTemplate[]) => void
  s: SettingsStyles
  theme: Theme
}): ReactElement {
  const updateAt = (index: number, patch: Partial<CleanupTemplate>): void => {
    setTemplates(templates.map((t, i) => (i === index ? { ...t, ...patch } : t)))
  }
  const removeAt = (index: number): void => {
    setTemplates(templates.filter((_, i) => i !== index))
  }
  const addTemplate = (): void => {
    setTemplates([...templates, { id: newTemplateId(), name: '', prompt: '' }])
  }

  return (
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
      <div style={s.label}>Cleanup templates</div>
      <span style={s.hint}>
        Format-to-X presets offered in the recordings list&apos;s Clean up menu, alongside plain full/light cleanup.
      </span>

      {templates.map((t, i) => (
        <div
          key={t.id}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '10px',
            borderRadius: '8px',
            border: `1px solid ${theme.border}`,
            marginTop: '4px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <input
              type="text"
              value={t.name}
              onChange={(e) => updateAt(i, { name: e.target.value })}
              placeholder="Template name (e.g. Email)"
              aria-label="Template name"
              style={{ ...s.input, flex: 1 }}
            />
            <button
              onClick={() => removeAt(i)}
              title={`Remove "${t.name || 'template'}"`}
              aria-label={`Remove "${t.name || 'template'}"`}
              style={{
                background: 'transparent',
                border: `1px solid ${theme.border}`,
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '11px',
                fontWeight: 600,
                color: theme.danger,
                cursor: 'pointer',
                fontFamily: 'inherit',
                flexShrink: 0
              }}
            >
              Remove
            </button>
          </div>
          <textarea
            value={t.prompt}
            onChange={(e) => updateAt(i, { prompt: e.target.value })}
            rows={4}
            placeholder="Instruction the AI applies to the raw transcript…"
            aria-label={`Instruction for ${t.name || 'the new template'}`}
            style={s.textarea}
          />
        </div>
      ))}

      <button
        onClick={addTemplate}
        style={{
          alignSelf: 'flex-start',
          marginTop: '4px',
          background: 'transparent',
          border: `1px solid ${theme.inputBorder}`,
          borderRadius: '6px',
          padding: '6px 12px',
          fontSize: '12px',
          fontWeight: 600,
          color: theme.accent,
          cursor: 'pointer',
          fontFamily: 'inherit'
        }}
      >
        + Add template
      </button>
    </div>
  )
}
