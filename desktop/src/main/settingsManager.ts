import { sanitizeCategories, type CustomCategory } from '../shared/categories'
import { DELETE_AFTER_DAYS } from '../shared/retention'
import { serverOrigin } from '../shared/serverOrigin'
import { LEGACY_COMMAND_HOTKEY } from '../shared/hotkey'
import { app } from 'electron'
import { clampRestoreDelay } from './dictation/clipboardRestore'
import { readFileSync, writeFileSync, existsSync, renameSync, openSync, fsyncSync, closeSync, unlinkSync, readdirSync, statSync } from 'fs'
import { dirname, join } from 'path'
// Type-only — no runtime dependency on the LLM prompt-building module (same
// pattern postprocess.ts already uses for CleanupMode). prompts.ts owns
// ToneProfileId + its human-readable descriptions (Work Item B).
import type { ToneProfileId } from './llm/prompts'
import { sanitizeSnippets, type Snippet } from './snippets'
import { DEFAULT_CLEANUP_TEMPLATES, type CleanupTemplate } from '../shared/cleanupTemplates'
import { currentTextModel } from '../shared/openaiModels'
import { STOP_AFTER_SILENCE } from '../shared/stopAfterSilence'
import { TEXT_SIZES } from '../shared/textSize'
import { currentClaudeModel } from '../shared/claudeModels'
export { DEFAULT_CLEANUP_TEMPLATES }

export type ProviderId =
  | 'openai'
  | 'elevenlabs'
  | 'selfhosted'
  | 'replicate'
  | 'groq'
  | 'deepgram'
  | 'assemblyai'
  | 'mistral'
  | 'parakeet'

export type AccentColor = 'graphite' | 'blue' | 'teal' | 'emerald' | 'amber'

// AI transcript-cleanup settings (v1.4 Work Item A). 'off' disables cleanup
// entirely; 'light'/'full' select the prompt-rule set in llm/prompts.ts.
export type CleanupMode = 'off' | 'light' | 'full'

export type AiProvider = 'openai' | 'anthropic' | 'replicate' | 'local'

// A user-editable "format to X" preset for on-demand cleanup (ROUGH-FIRST
// UX: full cleanup only runs automatically when cleanupAuto is on; by
// default the raw transcript pastes instantly and the user picks one of
// these — or a one-off custom instruction — from RecordingsPanel afterward).
// `prompt` is handed to llm/prompts.ts's buildFormatMessages() verbatim as
// the transform instruction.
export type { CleanupTemplate }

export interface AppSettings {
  sttProvider: 'openai' | 'elevenlabs'
  providerChain: ProviderId[]
  openaiApiKey: string
  openaiBaseUrl: string
  whisperModel: string
  elevenlabsApiKey: string
  // STT+ (v1.5): Replicate-hosted Whisper. `replicateApiKey` is shared with the
  // LLM side of the app (settings UI presents one "Replicate API key" field
  // that both the STT provider here and any future Replicate LLM candidate in
  // llm/provider.ts read from) — hence it's not named `sttReplicateApiKey`.
  // Empty string = provider unconfigured (see isProviderConfigured in
  // transcribe.ts). `sttReplicateModel` empty = the built-in default model
  // (see DEFAULT_REPLICATE_MODEL in transcribe.ts).
  replicateApiKey: string
  sttReplicateModel: string
  // Cloud STT+ (v1.6): BYO-key providers matching the mobile app's provider
  // chain (Groq/Deepgram/AssemblyAI/Mistral — see llm/groq.ts, llm/deepgram.ts,
  // llm/assembly.ts, llm/mistral.ts). Empty string = provider unconfigured,
  // same convention as replicateApiKey above. Each `stt<Provider>Model` is
  // empty = the client's built-in default model.
  groqApiKey: string
  sttGroqModel: string
  deepgramApiKey: string
  sttDeepgramModel: string
  assemblyaiApiKey: string
  sttAssemblyaiModel: string
  mistralApiKey: string
  sttMistralModel: string
  // STT+ (v1.5): Bearer token for a private/self-hosted STT server (the
  // `selfhosted` provider, which posts to `openaiBaseUrl`). Empty string (the
  // default) preserves today's behavior — no Authorization header is sent —
  // so existing self-hosted setups that don't require auth keep working
  // unchanged.
  sttApiKey: string
  /** The server that key was entered for (shared/serverOrigin.ts). It is not sent to any other. */
  sttApiKeyServer: string
  transcriptionLanguage: string
  transcriptionPrompt: string
  customVocabulary: string
  removedDefaultVocabulary: string[]
  // Legacy AI-post-processing toggle — superseded by cleanupEnabled/cleanupMode
  // below (STEP1/Work Item A). Kept and never dropped (settings invariant): old
  // settings.json files still carry it, and migrateCleanupSettings() below reads
  // it once to seed the new keys the first time a legacy file is loaded.
  aiPostProcessing: boolean
  // Additive v1.4 cleanup settings. `cleanupEnabled` gates whether the
  // on-demand "Clean up" action (RecordingsPanel) is available at all —
  // default true, since it's an explicit per-recording opt-in action and
  // never runs on its own. `cleanupMode` is the rule-set used both by
  // auto-cleanup (when cleanupAuto is on) and as the default level for the
  // on-demand "Clean up" action.
  cleanupEnabled: boolean
  cleanupMode: CleanupMode
  // ROUGH-FIRST UX (v1.4 PR2): whether cleanup runs automatically right
  // after STT, before paste. Default OFF — by default the raw transcript
  // pastes instantly (zero latency, predictable) and cleanup becomes an
  // explicit on-demand action instead. See migrateCleanupSettings() below
  // for how this is seeded from the legacy aiPostProcessing boolean.
  cleanupAuto: boolean
  // On-demand "format to X" presets, editable in CleanupPanel. Additive —
  // always present (seeded from DEFAULT_CLEANUP_TEMPLATES), never migrated
  // away from a legacy shape since this key didn't exist before PR2.
  cleanupTemplates: CleanupTemplate[]
  // Context-aware tone (v1.5 Work Item B). Default OFF — when on, the
  // cleanup pipeline (transcribe.ts) reads the foreground app's process name
  // (see context.ts — the ONLY module that touches `active-win`) and maps it
  // to a tone profile via `toneMap` below, then feeds that profile's register
  // description (llm/prompts.ts's TONE_PROFILE_DESCRIPTIONS) into the same
  // "Tone profile:" slot buildCleanupMessages already had. Never affects RAW
  // text — only the rewrite cleanup produces, and only meaning-preserving
  // register, per CLEANUP_RULES rule 7.
  contextAwareTone: boolean
  // Lowercased-substring-of-processName -> tone profile, user-editable in
  // Settings. Seeded once from DEFAULT_TONE_MAP below on first load (same
  // "seed once, then fully user-editable, never re-merged" contract as
  // cleanupTemplates) — an empty `{}` a user saved on purpose is respected,
  // not re-seeded.
  toneMap: Record<string, ToneProfileId>
  // macOS only. Off by default: context.ts's getActiveContext() always omits
  // the Screen Recording permission request, so `windowTitle` comes back ''
  // and no permission prompt ever fires — processName alone is enough to
  // drive toneMap matching. Flipping this on (via the explicit "Enable
  // window-title matching" button in Settings, never silently) lets
  // getActiveContext() also request the window title, which is what actually
  // triggers the OS permission prompt the first time.
  windowTitlePermissionEnabled: boolean
  // Snippets (Wispr-Flow parity): spoken trigger phrase -> replacement text,
  // applied by transcribe.ts to the final transcript via snippets.ts's
  // expandSnippets(). Additive key, default [] (= feature off); anything
  // malformed on disk is sanitized on load, never dropped wholesale.
  snippets: Snippet[]
  /** The user's own categories for recordings. */
  customCategories: CustomCategory[]
  aiProvider: AiProvider
  // Empty string = provider-appropriate default (e.g. api.openai.com for 'openai').
  aiBaseUrl: string
  /** The key for the server at aiBaseUrl, and the server it was entered for (shared/aiServer.ts). */
  aiServerKey: string
  aiServerKeyServer: string
  /** Who the user agreed to send the text of a day to, for a summary (daySummary.ts). */
  summaryRecipient: string
  /** The same for sorting: a yes to one is not a yes to the other. */
  sortRecipient: string
  // Empty string = a sensible built-in default model for the selected provider.
  aiModel: string
  anthropicApiKey: string
  /** Providers whose key was pasted and not accepted yet (keyStates.ts). Never the keys. */
  uncheckedKeys: string[]
  launchAtStartup: boolean
  /** The person has said whether the app may start with the system. Until then it does not. */
  startupAsked: boolean
  /** The person has decided about the old Ctrl+Shift+C for Command Mode. Somebody new never had it. */
  commandHotkeyAsked: boolean
  // Allow whisperio://toggle|start|stop|cancel|send links to drive dictation (default OFF, fail closed).
  allowUrlControl: boolean
  // By URL, toggle/start (begin recording) additionally need this. `send` is never allowed by URL.
  allowUrlStart: boolean
  // Periodic GitHub release check (privacy policy section 6). Off => no network request to GitHub.
  checkForUpdates: boolean
  /** App version for which the Linux "no secure keyring" warning was already shown ('' = never). */
  linuxKeyringWarningShownFor: string
  dictationHotkey: string
  dictateAndSendHotkey: string
  // COMMAND mode (v1.7): a dedicated hotkey that, instead of inserting the
  // spoken words, records a spoken INSTRUCTION and uses it to rewrite the
  // current clipboard text in place (see dictation/hotkeyManager.ts's
  // 'command' DictationState + transcribe.ts's rewriteClipboardForCommand).
  // Empty string = disabled (same "no candidates fallback" convention as
  // dictateAndSendHotkey/outputRecordingHotkey below — only the primary
  // dictationHotkey ever falls back to HOTKEY_CANDIDATES); defaulted non-empty
  // in DEFAULT_SETTINGS below so the feature is on out of the box.
  commandHotkey: string
  // Main dictation (+ dictate-and-send) hotkey behaviour: 'toggle' = press to
  // start, press again to stop; 'hold' = record while held, release to
  // transcribe (dictation/keyHold.ts; falls back to toggle where unsupported).
  hotkeyMode: 'toggle' | 'hold'
  // 'violet-legacy' (added in STEP0 theming wiring) was removed from the
  // product in VIOLET-OUT — see migrateLegacyTheme() below, which maps any
  // saved 'violet-legacy' value back to 'dark' on load.
  /** Percent, for the Settings and Recordings windows. */
  textSize: number
  /** 'system' = light or dark like the other programs. */
  theme: 'dark' | 'light' | 'system'
  accentColor: AccentColor
  inputDeviceId: string
  outputDeviceId: string
  saveRecordings: boolean
  /** With saveRecordings off: the text still goes into the history. */
  keepText: boolean
  /** What the summary of a day or a week should say. Empty = the built-in instruction. */
  summaryWish: string
  /** Recordings older than this many days are deleted. 0 = never. */
  deleteAfterDays: number
  deleteAfterWhat: 'audio' | 'all'
  /** A quiet sound at the start and end of a recording while another program covers the bar. */
  recordingSounds: boolean
  /** Skip uploading recordings that contain no speech (RMS energy gate). */
  silenceGate: boolean
  /** Voiced-frame threshold in dBFS, clamped to -70..-30 (lower = more sensitive). */
  silenceGateThresholdDbfs: number
  trimSilence: boolean
  /** Seconds of silence after which a dictation ends by itself. 0 = never. */
  stopAfterSilence: number
  // Opt-in: after auto-paste, put the user's previous clipboard back (only if
  // the clipboard still holds the dictated text). See dictation/clipboardRestore.ts.
  restoreClipboard: boolean
  /** Windows: paste into the window the dictation started in, or nowhere. On for new users only (loadSettings). */
  lockTargetWindow: boolean
  /** Windows: press Enter after every dictation that was pasted into the window it started in. */
  dictateAlwaysSends: boolean
  /** Windows: paste the text while the person still speaks, piece by piece, only in the window the dictation started in. */
  livePaste: boolean
  // Minimum wait (ms, clamped 300..3000) after the paste keystroke before the
  // previous clipboard is restored. Restore is a heuristic: there is no OS
  // "paste happened" event. Ignored while restoreClipboard is off (default).
  clipboardRestoreDelayMs: number
  outputRecordingHotkey: string
  fallbackEnabled: boolean
  // EXPERIMENTAL (spike): enables the on-device 'parakeet' provider. Default off.
  experimentalParakeet: boolean
  // Opt-in history encryption (recordingStore seals index.json when true). Default OFF. Changed ONLY
  // through setHistoryEncryption (IPC history:encryption:set); settings:save strips this key so the
  // renderer cannot flip it via the generic setter.
  encryptHistory: boolean
  // GitHub secret-store selection (NON-SECRET metadata only). The access token
  // and the encryption key are never stored here — they live Keychain-wrapped
  // via secretVault.ts. Secrets themselves are only ever committed to the repo
  // as an AES-256-GCM envelope.
  githubUser: string
  githubRepo: string
  githubBranch: string
}

// Canonical seed source for the built-in vocabulary. This is the immutable
// "defaults" list — it is never hard-deleted. Users soft-delete individual
// entries via `removedDefaultVocabulary`, and "restore defaults" simply clears
// that set. Keep this list in sync with the renderer copy in SettingsForm.tsx.
export const DEFAULT_VOCABULARY_TERMS: string[] = [
  'git', 'GitHub', 'npm', 'yarn', 'pnpm', 'pip', 'Docker', 'Kubernetes', 'kubectl',
  'TypeScript', 'JavaScript', 'React', 'Next.js', 'Node.js', 'VS Code', 'API', 'CLI',
  'SSH', 'YAML', 'JSON', 'REST', 'GraphQL', 'webpack', 'ESLint', 'Prettier',
  'PostgreSQL', 'MongoDB', 'Redis', 'AWS', 'Azure', 'Terraform', 'CI/CD', 'DevOps',
  'localhost', 'regex', 'boolean', 'middleware', 'endpoint', 'repository', 'README',
  'Vite', 'Vitest', 'Electron', 'Python', 'FastAPI', 'Whisper', 'OpenAI'
]

// Seed for the app -> tone profile map (Context-aware tone, v1.5 Work Item
// B). Keys are lowercased substrings matched against the foreground
// process name (see context.ts's resolveToneProfile) — e.g. "code" matches
// both "Visual Studio Code" and "Code — Insiders". Purely a starting point:
// fully user-editable in Settings, and never re-applied over user edits once
// `toneMap` exists on disk (see migrateToneMap below).
export const DEFAULT_TONE_MAP: Record<string, ToneProfileId> = {
  slack: 'casual',
  discord: 'casual',
  whatsapp: 'casual',
  telegram: 'casual',
  gmail: 'formal',
  outlook: 'formal',
  mail: 'formal',
  vscode: 'technical',
  cursor: 'technical',
  windsurf: 'technical',
  jetbrains: 'technical',
  code: 'technical'
}

function splitTerms(value: string): string[] {
  return value
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

/**
 * The effective vocabulary actually handed to the transcription providers:
 * the active (non-soft-deleted) default terms followed by the user's own
 * additional terms, de-duplicated case-insensitively. Returned as a
 * comma-separated string to match the shape the providers already consume.
 */
export function getActiveVocabulary(settings: AppSettings): string {
  const removed = new Set((settings.removedDefaultVocabulary ?? []).map((t) => t.toLowerCase()))
  const activeDefaults = DEFAULT_VOCABULARY_TERMS.filter((t) => !removed.has(t.toLowerCase()))
  const custom = splitTerms(settings.customVocabulary ?? '')
  const seen = new Set<string>()
  const out: string[] = []
  for (const term of [...activeDefaults, ...custom]) {
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(term)
  }
  return out.join(', ')
}

const DEFAULT_SETTINGS: AppSettings = {
  sttProvider: 'openai',
  providerChain: ['openai'],
  openaiApiKey: '',
  openaiBaseUrl: '',
  whisperModel: '',
  elevenlabsApiKey: '',
  replicateApiKey: '',
  sttReplicateModel: '',
  groqApiKey: '',
  sttGroqModel: '',
  deepgramApiKey: '',
  sttDeepgramModel: '',
  assemblyaiApiKey: '',
  sttAssemblyaiModel: '',
  mistralApiKey: '',
  sttMistralModel: '',
  sttApiKey: '',
  sttApiKeyServer: '',
  transcriptionLanguage: 'auto',
  transcriptionPrompt: '',
  // `customVocabulary` now holds only the user's own additional terms; the
  // built-in seed lives in DEFAULT_VOCABULARY_TERMS and is merged in at
  // read-time via getActiveVocabulary().
  customVocabulary: '',
  removedDefaultVocabulary: [],
  aiPostProcessing: false,
  cleanupEnabled: true,
  cleanupMode: 'full',
  cleanupAuto: false,
  cleanupTemplates: DEFAULT_CLEANUP_TEMPLATES,
  contextAwareTone: false,
  toneMap: DEFAULT_TONE_MAP,
  windowTitlePermissionEnabled: false,
  snippets: [],
  customCategories: [],
  aiProvider: 'openai',
  aiBaseUrl: '',
  aiServerKey: '',
  aiServerKeyServer: '',
  summaryRecipient: '',
  sortRecipient: '',
  aiModel: '',
  anthropicApiKey: '',
  uncheckedKeys: [],
  launchAtStartup: false,
  startupAsked: false,
  commandHotkeyAsked: true,
  allowUrlControl: false,
  allowUrlStart: false,
  checkForUpdates: true,
  linuxKeyringWarningShownFor: '',
  dictationHotkey: '',
  dictateAndSendHotkey: '',
  // Empty on purpose: a global Ctrl+Shift+C took copying away from terminals. See LEGACY_COMMAND_HOTKEY.
  commandHotkey: '',
  hotkeyMode: 'toggle',
  textSize: 100,
  theme: 'system',
  accentColor: 'blue',
  inputDeviceId: '',
  outputDeviceId: '',
  saveRecordings: true,
  keepText: false,
  summaryWish: '',
  deleteAfterDays: 0,
  deleteAfterWhat: 'audio',
  recordingSounds: true,
  silenceGate: false,
  silenceGateThresholdDbfs: -50,
  trimSilence: false,
  stopAfterSilence: 0,
  restoreClipboard: false,
  lockTargetWindow: true,
  dictateAlwaysSends: false,
  livePaste: false,
  clipboardRestoreDelayMs: 700,
  outputRecordingHotkey: '',
  fallbackEnabled: false,
  experimentalParakeet: false,
  encryptHistory: false,
  githubUser: '',
  githubRepo: '',
  githubBranch: ''
}

function getSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

/**
 * Migrate legacy (pre-soft-delete) settings. Old files stored the entire
 * vocabulary — defaults + user additions — flattened into `customVocabulary`
 * with no `removedDefaultVocabulary`. Reconstruct the soft-delete state
 * losslessly: any default term the user had stripped out becomes soft-deleted,
 * and any remaining terms that aren't defaults become their own additions.
 */
function migrateVocabulary(parsed: Partial<AppSettings>): Partial<AppSettings> {
  if (parsed.removedDefaultVocabulary !== undefined || typeof parsed.customVocabulary !== 'string') {
    return parsed
  }
  const terms = splitTerms(parsed.customVocabulary)
  const present = new Set(terms.map((t) => t.toLowerCase()))
  const defaultKeys = new Set(DEFAULT_VOCABULARY_TERMS.map((t) => t.toLowerCase()))
  const removedDefaultVocabulary = DEFAULT_VOCABULARY_TERMS.filter((t) => !present.has(t.toLowerCase()))
  const additions = terms.filter((t) => !defaultKeys.has(t.toLowerCase()))
  return { ...parsed, removedDefaultVocabulary, customVocabulary: additions.join(', ') }
}

/**
 * Migrate the legacy `aiPostProcessing` boolean into the ROUGH-FIRST v1.4 PR2
 * cleanup keys. Runs ONLY when the saved JSON has no `cleanupAuto` yet —
 * that's the one key this migration owns, so guarding on it (rather than
 * `cleanupEnabled`/`cleanupMode`, which an earlier PR1 migration may already
 * have set) makes this idempotent AND still fires exactly once for a file
 * that went through PR1's migration but predates `cleanupAuto` entirely.
 * `aiPostProcessing` itself is never dropped (settings invariant).
 *
 * Note this seeds `cleanupAuto`, NOT `cleanupEnabled`: cleanupEnabled now
 * means "the on-demand Clean up action is available at all" (default true,
 * unrelated to whether the user used to have auto-cleanup on), so the
 * legacy flag no longer touches it — only whether auto-cleanup opts in.
 *
 * true  -> cleanupAuto: true,  cleanupMode: 'full' if not already set
 *          (previous behavior: cleanup ran automatically on every dictation)
 * false -> cleanupAuto: false                        (mode untouched)
 */
function migrateCleanupSettings(parsed: Partial<AppSettings>): Partial<AppSettings> {
  if (parsed.cleanupAuto !== undefined) {
    return parsed
  }
  if (parsed.aiPostProcessing === undefined) {
    return parsed
  }
  return parsed.aiPostProcessing
    ? { ...parsed, cleanupAuto: true, cleanupMode: parsed.cleanupMode ?? 'full' }
    : { ...parsed, cleanupAuto: false }
}

/**
 * Migrate the removed 'violet-legacy' theme and 'violet' accent values
 * (VIOLET-OUT: violet is gone from the product entirely) into their closest
 * still-supported equivalents. Old shipped builds may have persisted either
 * value to settings.json; this only ever remaps those two literal values, so
 * it's idempotent — a second load of an already-migrated (or never-violet)
 * file is a no-op. Keys are never dropped, only the value is mapped, per the
 * settings invariant.
 *
 * theme:       'violet-legacy' -> 'dark'
 * accentColor: 'violet'        -> 'teal'
 */
function migrateLegacyTheme(parsed: Partial<AppSettings>): Partial<AppSettings> {
  const raw = parsed as Record<string, unknown>
  const migrated: Partial<AppSettings> = { ...parsed }
  if (raw.theme === 'violet-legacy') {
    migrated.theme = 'dark'
  }
  if (raw.accentColor === 'violet') {
    migrated.accentColor = 'teal'
  }
  return migrated
}

/**
 * Seed `toneMap` the first time a settings file loads without one (fresh
 * installs and every pre-v1.5.x file alike) — same "seed once, then fully
 * user-editable, never re-merged" contract as cleanupTemplates. Idempotent:
 * guarded on `toneMap === undefined`, so a second load of an already-seeded
 * file (even one a user edited down to `{}`) is a no-op. Always hands back a
 * fresh copy of DEFAULT_TONE_MAP rather than the shared module constant, so
 * nothing downstream can mutate it in place.
 */
function migrateToneMap(parsed: Partial<AppSettings>): Partial<AppSettings> {
  if (parsed.toneMap !== undefined) return parsed
  return { ...parsed, toneMap: { ...DEFAULT_TONE_MAP } }
}

/** What loadSettings gives. The mark is not a setting, so it is not a part of AppSettings. */
export interface LoadedSettings extends AppSettings {
  // Set when these are not the settings the person chose: the file cannot be read ('unreadable', never stored) or was
  // damaged or lost ('damaged', stored until the person confirms the new ones by saving null). Nothing is sent then.
  settingsUnknown?: 'unreadable' | 'damaged' | null
}

type SpeechChoice = Pick<AppSettings, 'providerChain' | 'openaiBaseUrl'>
/** settings.json. `thisVersion` is there only when 1.6 would misread the choice: `written` stands in the usual place then. */
type FileSettings = Partial<LoadedSettings> & { thisVersion?: { choice: SpeechChoice; written: SpeechChoice } }

/**
 * 1.6 reads the same file, and takes a provider it does not know for OpenAI. It does not know 'parakeet', nor that damaged
 * settings are nobody's choice, so it would send audio there with a stored key. It gets the other chosen providers, or
 * else a server without an address, with which it sends nothing and asks for the settings.
 */
function forFile(settings: LoadedSettings): FileSettings {
  const chain: string[] = settings.providerChain?.length ? settings.providerChain : [settings.sttProvider]
  if (!settings.settingsUnknown && !chain.includes('parakeet')) return settings
  const rest = settings.settingsUnknown ? [] : (settings.providerChain ?? []).filter((p) => p !== 'parakeet')
  const choice = { providerChain: settings.providerChain, openaiBaseUrl: settings.openaiBaseUrl }
  const written: SpeechChoice = rest.length > 0 ? { ...choice, providerChain: rest } : { providerChain: ['selfhosted'], openaiBaseUrl: '' }
  return { ...settings, ...written, thisVersion: { choice, written } }
}

/** The other way. Whoever chose something else in 1.6 meanwhile keeps that. */
function fromFile({ thisVersion, ...settings }: FileSettings): Partial<LoadedSettings> {
  if (!thisVersion?.choice || !thisVersion.written) return settings
  const { choice, written } = thisVersion
  const same = written.openaiBaseUrl === settings.openaiBaseUrl && JSON.stringify(written.providerChain) === JSON.stringify(settings.providerChain)
  return same ? { ...settings, ...choice } : settings
}

// A transient lock (antivirus, backup agent, indexer) on settings.json must
// never be mistaken for corruption: retry, then fall back to what was read
// last WITHOUT ever overwriting the file.
const TRANSIENT_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const READ_RETRIES = 5
const READ_BACKOFF_MS = [25, 50, 100, 200]
const RENAME_RETRIES = 5

let sleepImpl: (ms: number) => void = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Test hook: replace the blocking sleep; call with no arg to restore. */
export function setSleepSyncForTests(fn?: (ms: number) => void): void {
  sleepImpl = fn ?? ((ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) })
}

function errCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : 'unknown'
}

function isTransient(err: unknown): boolean {
  return TRANSIENT_CODES.has(errCode(err))
}

// True while the on-disk settings could not be read (transient lock that
// outlasted the retries, or a corrupt file that could not be moved aside).
// loadSettings serves what it read last and saveSettings refuses to write, so the
// user's real file is never clobbered. Re-evaluated on every loadSettings().
let settingsUnavailable = false

/** True when the last load could not read settings.json (saves are refused). */
export function areSettingsUnavailable(): boolean {
  return settingsUnavailable
}

// What was read or saved last. In force while the file cannot be read: the defaults would send audio to OpenAI.
let last: { path: string; settings: LoadedSettings } | null = null
// The file was there in this session, but could not be read, and nothing was read before.
let unreadSince = ''
// This session began without any file. The first key is stored a moment before the first settings.
let firstStart = ''

/** True when something in this session had to do without the settings. */
export const wereSettingsUnreadable = (): boolean => unreadSince !== ''

/** One quick try, without the waiting of loadSettings. */
export function canReadSettingsNow(): boolean {
  try {
    readFileSync(getSettingsPath(), 'utf-8')
    return true
  } catch (err) {
    return errCode(err) === 'ENOENT'
  }
}

/** Really not there. existsSync also says no when the system only refuses to look. */
function isMissing(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch (err) {
    return errCode(err) === 'ENOENT'
  }
}

/**
 * There is no file. False when there was one: it went away in this session, a damaged one was moved aside, or API keys
 * are stored. A stored OpenAI key with the default settings would send audio to OpenAI.
 */
function isFirstStart(path: string): boolean {
  if (last?.path === path || unreadSince === path) return false
  if (firstStart === path) return true
  try {
    const names = readdirSync(dirname(path))
    if (names.some((name) => name.startsWith('settings.corrupt-') || name === 'provider-keys.enc.json')) return false
  } catch { /* no folder yet */ }
  firstStart = path
  return true
}

function remember(path: string, settings: LoadedSettings): void {
  last = { path, settings: structuredClone(settings) }
}

/** What was read last, or the defaults marked as not chosen by anybody. */
function withoutFile(path: string, why: 'unreadable' | 'damaged'): LoadedSettings {
  return last?.path === path ? structuredClone(last.settings) : { ...DEFAULT_SETTINGS, settingsUnknown: why }
}

/** The file is gone or was damaged: write what is in force, so that it is the same after a restart. */
function writeAgain(path: string): LoadedSettings {
  const settings = withoutFile(path, 'damaged')
  try {
    writeSettingsFile(path, settings)
  } catch (err) {
    console.error(`[Whisperio] settings.json could not be written again (${errCode(err)}).`)
  }
  return settings
}

/** Test hook: as after a start. */
export function forgetSettingsForTests(): void {
  last = null
  unreadSince = ''
  firstStart = ''
}

class SettingsUnavailableError extends Error {
  constructor() {
    super('Settings file could not be read; refusing to overwrite it. Try again shortly.')
    this.name = 'SettingsUnavailableError'
  }
}

function readSettingsText(filePath: string): string {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(filePath, 'utf-8')
    } catch (err) {
      if (attempt < READ_RETRIES - 1 && isTransient(err)) {
        sleepImpl(READ_BACKOFF_MS[Math.min(attempt, READ_BACKOFF_MS.length - 1)])
        continue
      }
      throw err
    }
  }
}

/** Move a corrupt settings file aside to a fresh timestamped name. Never overwrites a backup. */
function quarantineCorrupt(filePath: string): boolean {
  const base = filePath.replace(/\.json$/i, '')
  const stamp = Date.now()
  for (let n = 0; n < 100; n++) {
    const candidate = `${base}.corrupt-${stamp}${n === 0 ? '' : `-${n}`}.json`
    if (existsSync(candidate)) continue
    try {
      renameSync(filePath, candidate)
      console.error(`[Whisperio] settings.json was corrupt; moved aside to ${candidate}.`)
      return true
    } catch (err) {
      console.error(`[Whisperio] Failed to move corrupt settings.json aside (${errCode(err)}).`)
      return false
    }
  }
  return false
}

export function clampSilenceGateThreshold(v: unknown): number {
  const n = typeof v === 'number' ? v : Number.NaN
  if (!Number.isFinite(n)) return -50
  return Math.min(-30, Math.max(-70, n))
}

export function loadSettings(): LoadedSettings {
  const filePath = getSettingsPath()
  if (isMissing(filePath)) {
    settingsUnavailable = false
    return isFirstStart(filePath) ? { ...DEFAULT_SETTINGS } : writeAgain(filePath)
  }
  let raw: string
  try {
    raw = readSettingsText(filePath)
  } catch (err) {
    // Not corruption: leave the file alone, refuse saves.
    settingsUnavailable = true
    if (last?.path !== filePath) unreadSince = filePath
    console.error(`[Whisperio] settings.json could not be read (${errCode(err)}); saves disabled until it is readable.`)
    return withoutFile(filePath, 'unreadable')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    // Syntax error or wrong shape: genuinely corrupt (e.g. truncated by a
    // crash). Preserve it so the loss is recoverable, then write a new one.
    settingsUnavailable = !quarantineCorrupt(filePath)
    return settingsUnavailable ? withoutFile(filePath, 'damaged') : writeAgain(filePath)
  }
  settingsUnavailable = false
  const migrated = migrateToneMap(migrateLegacyTheme(migrateCleanupSettings(migrateVocabulary(fromFile(parsed as FileSettings)))))
  // Who already uses the app keeps what it did before: an update must not change where the text goes, or how it looks.
  // A settings file that never stored the command hotkey keeps the one it had.
  const merged = { ...DEFAULT_SETTINGS, commandHotkey: LEGACY_COMMAND_HOTKEY, lockTargetWindow: false, theme: 'dark' as const, launchAtStartup: true, startupAsked: true, commandHotkeyAsked: false, ...migrated }
  const aiModel = typeof merged.aiModel === 'string' ? merged.aiModel : ''
  merged.aiModel = merged.aiProvider === 'anthropic' ? currentClaudeModel(aiModel) : currentTextModel({ ...merged, aiModel }) ?? ''
  // Saved by a version that did not remember it: the key belongs to the address next to it.
  if (migrated.sttApiKeyServer === undefined) merged.sttApiKeyServer = serverOrigin(merged.openaiBaseUrl)
  merged.clipboardRestoreDelayMs = clampRestoreDelay(merged.clipboardRestoreDelayMs)
  if (merged.hotkeyMode !== 'toggle' && merged.hotkeyMode !== 'hold') merged.hotkeyMode = 'toggle'
  merged.silenceGateThresholdDbfs = clampSilenceGateThreshold(merged.silenceGateThresholdDbfs)
  // Snippets migration: pre-snippets files have no key -> [] (fresh array, not
  // the shared default); a hand-edited non-array or bad entries are filtered.
  merged.snippets = sanitizeSnippets(merged.snippets)
  // Anything that is not one of the choices means never: a typing error in the file must not delete a history.
  if (!DELETE_AFTER_DAYS.includes(merged.deleteAfterDays)) merged.deleteAfterDays = 0
  if (!TEXT_SIZES.includes(merged.textSize)) merged.textSize = 100
  if (typeof merged.summaryWish !== 'string') merged.summaryWish = ''
  if (!STOP_AFTER_SILENCE.includes(merged.stopAfterSilence)) merged.stopAfterSilence = 0
  if (merged.deleteAfterWhat !== 'all') merged.deleteAfterWhat = 'audio'
  if (!Array.isArray(merged.uncheckedKeys)) merged.uncheckedKeys = []
  merged.customCategories = sanitizeCategories(merged.customCategories)
  remember(filePath, merged)
  return merged
}

export function saveSettings(settings: Partial<LoadedSettings>): LoadedSettings {
  const current = loadSettings()
  if (settingsUnavailable) throw new SettingsUnavailableError()
  const merged = { ...current, ...settings }
  if (merged.settingsUnknown === null) delete merged.settingsUnknown
  const filePath = getSettingsPath()
  writeSettingsFile(filePath, merged)
  remember(filePath, merged)
  return merged
}

/**
 * A program that was killed while saving leaves `settings.json.<pid>.<time>.tmp` behind. The real file is whole then, old
 * or new. Called once at the start; a file from the last minute may still be in use.
 */
export function removeUnfinishedSettings(now = Date.now()): void {
  const dir = dirname(getSettingsPath())
  try {
    for (const name of readdirSync(dir)) {
      const written = /^settings\.json\.\d+\.(\d+)\.tmp$/.exec(name)
      if (!written || now - Number(written[1]) < 60_000) continue
      try { unlinkSync(join(dir, name)) } catch { /* the next start tries again */ }
    }
  } catch { /* no folder yet */ }
}

/**
 * A file from an earlier version may still hold what 1.6 misreads, and reading it changes nothing. Called once at the
 * start, so that whoever goes back without having saved anything is safe too (see forFile).
 */
export function writeForOlderVersions(): void {
  const settings = loadSettings()
  if (settingsUnavailable || forFile(settings) === settings) return
  try {
    saveSettings({})
  } catch (err) {
    console.error(`[Whisperio] settings.json could not be written for older versions (${errCode(err)}).`)
  }
}

function writeSettingsFile(filePath: string, settings: LoadedSettings): void {
  // Durable atomic write: temp file -> fsync -> rename over settings.json.
  // A crash/power loss leaves the previous, valid file or the complete new one.
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(forFile(settings), null, 2), 'utf-8')
    const fd = openSync(tmpPath, 'r+')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmpPath, filePath)
        break
      } catch (err) {
        if (attempt < RENAME_RETRIES - 1 && isTransient(err)) {
          sleepImpl(READ_BACKOFF_MS[Math.min(attempt, READ_BACKOFF_MS.length - 1)])
          continue
        }
        throw err
      }
    }
  } catch (err) {
    try { unlinkSync(tmpPath) } catch { /* best-effort cleanup */ }
    throw err
  }
}

export function getSetting<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return loadSettings()[key]
}
