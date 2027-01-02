export interface OverlayInfo {
  sourceName: string
  stopHotkey: string
  /** true when the dictate hotkey runs hold-to-talk (release ends recording) */
  hold?: boolean
  /** Enter follows the text. */
  sends?: boolean
  /** Escape works. */
  canCancel?: boolean
  recordingType: 'input' | 'output'
  /** A multi-speaker recording: saved to the history, not pasted. */
  conversation?: boolean
  /** A spoken command: it can be cancelled until the answer is there. */
  command?: boolean
  /** The AI is working on the clipboard (command mode). */
  rewriting?: boolean
}

export interface DictationAPI {
  /** `live` = give one piece after the other while the recording goes on (sendPiece). */
  onActivate: (callback: (sessionId?: number, live?: boolean) => void) => () => void
  onActivateOutput: (callback: (sessionId?: number) => void) => () => void
  onActivateConversation: (callback: (sessionId?: number) => void) => () => void
  onDeactivate: (callback: (sessionId: number) => void) => () => void
  /** The recording window's stream opened or closed (sent to every display's bar). */
  onMicLive: (callback: (live: boolean) => void) => () => void
  /** Word count to confirm after a paste; null takes the confirmation away. */
  onPasted: (callback: (words: number | null) => void) => () => void
  /** A sentence for the bar when there is nothing to paste; null takes it away. */
  onNote: (callback: (note: string | null) => void) => () => void
  /** With the name of the open microphone, for the bar only. */
  reportMicLive: (live: boolean, name?: string) => void
  /** The bar page listens now: ask for the state it may have missed. */
  reportReady: () => void
  /** The bar with Stop is in the page for this session; the microphone never opens without this. */
  reportBarReady: (sessionId: number) => void
  /** The bar was covered by another program, or can be seen again. */
  reportBarVisible: (visible: boolean) => void
  /** A sound for when the bar cannot be seen. */
  onCue: (callback: (kind: 'start' | 'end') => void) => () => void
  /** How loud the open microphone is, 0 to 1, for the bars on every display. */
  reportLevel: (level: number) => void
  onLevel: (callback: (level: number) => void) => () => void
  /** Seconds until the silence ends the dictation, null = somebody speaks again. */
  reportSilence: (left: number | null) => void
  /** ... and it has been painted: the microphone opens at once. */
  reportBarShown: (sessionId: number) => void
  /** Stop recording and hand the audio on, as the hotkey does. */
  /** 'silence' = nobody pressed anything. */
  requestStop: (why?: 'silence') => void
  /** Gives up on the session, like Escape. */
  requestCancel: () => void
  /** How many dictations without a text wait for a decision; they are in memory only. */
  onUnsaved: (callback: (count: number) => void) => () => void
  /** Whether the one on the bar is in the history. */
  onWaitingSaved: (callback: (saved: boolean) => void) => () => void
  /** Why it has no text, in a few words; '' when nothing short can be said. */
  onWaitingWhy: (callback: (why: string) => void) => () => void
  /** A hotkey was pressed, and no provider is set up. */
  onNeedsSetup: (callback: (on: boolean) => void) => () => void
  decideUnsaved: (action: 'retry' | 'save' | 'discard') => void
  /** The hotkey that brings the keyboard to the bar. Null = none works now. */
  onBarKey: (callback: (key: string | null) => void) => () => void
  /** It was pressed, and this bar has the keyboard. */
  onChoose: (callback: () => void) => () => void
  /** `back` = to the window the person was in before. */
  leaveBar: (back: boolean) => void
  /** Safety copy of the recording in progress. */
  appendDraft: (sessionId: number, piece: ArrayBuffer) => Promise<void>
  onCancel: (callback: () => void) => () => void
  onPause: (callback: (on: boolean) => void) => () => void
  /** Cancelled, but keep the recording in memory until onUndo or onForget. */
  onSetAside: (callback: () => void) => () => void
  onUndo: (callback: (sessionId: number) => void) => () => void
  onForget: (callback: () => void) => () => void
  /** Whether the dictation that was just cancelled can be brought back. */
  /** 'rest' = a part is pasted already. */
  onUndoOffer: (callback: (offered: boolean | 'rest') => void) => () => void
  /** One piece of a dictation that goes on. Gives its text, or fails when main did not take it. */
  sendPiece?: (sessionId: number, audio: ArrayBuffer, wav: ArrayBuffer | null) => Promise<string>
  requestUndo: () => void
  onStateChanged: (callback: (state: string) => void) => () => void
  onOverlayInfo: (callback: (info: OverlayInfo) => void) => () => void
  sendResult: (text: string, sessionId?: number, reason?: 'silent' | 'empty' | 'nothing' | 'said') => Promise<void>
  transcribe: (audioData: ArrayBuffer, filename: string, wavData?: ArrayBuffer | null, recordingId?: string | null, sessionId?: number) => Promise<string>
  reportError?: (title: string, body: string) => Promise<void>
}

export interface ModelInfo {
  id: string
  name: string
  size: string
  sizeBytes: number
  description: string
  filename: string
  url: string
}

export interface LocalModel {
  id: string
  name: string
  filename: string
  filepath: string
  size: number
  downloaded: boolean
}

export interface DownloadProgress {
  modelId: string
  percent: number
  downloadedBytes: number
  totalBytes: number
}

export interface ModelsAPI {
  available: () => Promise<ModelInfo[]>
  local: () => Promise<LocalModel[]>
  download: (modelId: string) => Promise<string>
  downloadCustom: (url: string, filename: string) => Promise<string>
  cancelDownload: (modelId: string) => Promise<boolean>
  delete: (modelId: string) => Promise<boolean>
  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => () => void
}

// Context-aware tone (v1.5 Work Item B). Kept as its own local type — same
// "preload owns its own copy" convention as everything else in this file —
// rather than importing src/main/llm/prompts.ts's ToneProfileId (different
// electron-vite build target).
export type ToneProfileId = 'neutral' | 'casual' | 'formal' | 'technical'

export interface AppSettings {
  sttProvider: string
  providerChain: string[]
  openaiApiKey: string
  openaiBaseUrl: string
  whisperModel: string
  elevenlabsApiKey: string
  replicateApiKey: string
  sttReplicateModel: string
  groqApiKey: string
  sttGroqModel: string
  deepgramApiKey: string
  sttDeepgramModel: string
  assemblyaiApiKey: string
  sttAssemblyaiModel: string
  mistralApiKey: string
  sttMistralModel: string
  sttApiKey: string
  /** The server that key was entered for; it is not sent to any other. */
  sttApiKeyServer: string
  transcriptionLanguage: string
  transcriptionPrompt: string
  customVocabulary: string
  removedDefaultVocabulary: string[]
  aiPostProcessing: boolean
  cleanupEnabled: boolean
  cleanupMode: 'off' | 'light' | 'full'
  cleanupAuto: boolean
  cleanupTemplates: CleanupTemplate[]
  // Context-aware tone (v1.5 Work Item B) — see settingsManager.ts's
  // AppSettings for the full doc comment on these three fields.
  contextAwareTone: boolean
  toneMap: Record<string, ToneProfileId>
  windowTitlePermissionEnabled: boolean
  /** Snippets: spoken trigger phrase -> replacement text (whole-transcript, case-insensitive). */
  snippets: { trigger: string; text: string }[]
  customCategories: { id: string; label: string }[]
  aiProvider: 'openai' | 'anthropic' | 'replicate' | 'local'
  aiBaseUrl: string
  /** The key for the server at aiBaseUrl, and the server it was entered for. */
  aiServerKey: string
  aiServerKeyServer: string
  /** Who the user agreed to send the text of a day to, for a summary. */
  summaryRecipient: string
  /** The same for sorting. */
  sortRecipient: string
  aiModel: string
  anthropicApiKey: string
  /** Providers whose key was pasted and not accepted yet. */
  uncheckedKeys: string[]
  launchAtStartup: boolean
  startupAsked: boolean
  /** The person has decided about the old Ctrl+Shift+C for Command Mode. */
  commandHotkeyAsked: boolean
  allowUrlControl: boolean
  allowUrlStart: boolean
  checkForUpdates: boolean
  // Read-only here: switched only via history:encryption:set (settings:save strips it).
  encryptHistory: boolean
  dictationHotkey: string
  dictateAndSendHotkey: string
  commandHotkey: string
  hotkeyMode: 'toggle' | 'hold'
  textSize: number
  theme: 'dark' | 'light' | 'system'
  /** Internal: app version the Linux basic_text warning was last shown for (no UI control). */
  linuxKeyringWarningShownFor: string
  accentColor: 'graphite' | 'blue' | 'teal' | 'emerald' | 'amber'
  inputDeviceId: string
  outputDeviceId: string
  saveRecordings: boolean
  keepText: boolean
  deleteAfterDays: number
  deleteAfterWhat: 'audio' | 'all'
  /** A quiet sound at the start and end of a recording while another program covers the bar. */
  recordingSounds: boolean
  silenceGate: boolean
  silenceGateThresholdDbfs: number
  trimSilence: boolean
  /** What the summary of a day or a week should say. Empty = the built-in instruction. */
  summaryWish: string
  /** Seconds of silence after which a dictation ends by itself. 0 = never. */
  stopAfterSilence: number
  restoreClipboard: boolean
  /** Windows: paste into the window the dictation started in, or nowhere. */
  lockTargetWindow: boolean
  /** Windows: press Enter after every dictation that was pasted into the window it started in. */
  dictateAlwaysSends: boolean
  /** Windows: paste the text while the person still speaks, in the window the dictation started in. */
  livePaste: boolean
  clipboardRestoreDelayMs: number
  outputRecordingHotkey: string
  fallbackEnabled: boolean
  experimentalParakeet: boolean
  githubUser: string
  githubRepo: string
  githubBranch: string
}

export interface CleanupTemplate {
  id: string
  name: string
  prompt: string
}

/** Which hotkey the user wants and which one really works (null = none). */
/** `backup`: a hotkey from the keyboard that works beside a media key. */
export type HotkeyStatus = Record<'dictation' | 'send' | 'command' | 'output', { wanted: string; active: string | null; backup?: string }>

export interface SettingsAPI {
  load: () => Promise<AppSettings>
  save: (settings: Partial<AppSettings>) => Promise<AppSettings>
  pauseHotkeys: () => void
  resumeHotkeys: () => void
  onSetTab: (callback: (tab: string) => void) => () => void
  // Whether OS-backed secure storage is available for provider API keys (see
  // src/main/secure/keyStore.ts). Informational only — used to render an
  // honest hint next to key fields; never gates saving/loading.
  hotkeyStatus: () => Promise<HotkeyStatus>
  /** Opens the settings window on the tab that fixes a problem. */
  openTab: (tab: 'providers' | 'audio') => void
  onHotkeysChanged: (callback: (status: HotkeyStatus) => void) => () => void
  /** A media key was pressed while a hotkey is being chosen. */
  onMediaKey: (callback: (key: string) => void) => () => void
  /** "Hold to talk" was switched in the tray menu. */
  onHotkeyMode: (callback: (mode: 'toggle' | 'hold') => void) => () => void
  /** Sends the key to its own provider once, to see whether it is accepted. */
  checkKey: (provider: string, key: string) => Promise<{ ok: boolean | null; message: string }>
  /** What is known about these keys (provider id -> key): in use before, accepted, refused, or new. */
  keyStates: (keys: Record<string, string>) => Promise<Record<string, 'known' | 'accepted' | 'refused' | 'new'>>
  onKeyStates: (callback: () => void) => () => void
  /** Asks the AI provider for cleanup to write a template from a description. Sends nothing unless the saved provider is `goesTo`. */
  writeTemplate: (description: string, goesTo: string) => Promise<{ ok: true; prompt: string } | { ok: false; message: string }>
  /** Opens the provider's page for making a key, in the browser. */
  openKeyPage: (provider: string) => Promise<void>
  /** Asks the system for microphone access (macOS shows its dialog). Does not open the microphone. */
  askMicrophoneAccess: () => Promise<boolean>
  keyStorageAvailable: () => Promise<boolean>
  linuxKeyringWarning: () => Promise<string | null>
  /** Whether Windows will start the app at login. Null = not known. */
  startsWithSystem: () => Promise<boolean | null>
  /** Opens the list of startup apps in the settings of Windows. */
  openStartupApps: () => Promise<void>
  onSecureStorageWarning: (callback: (message: string) => void) => () => void
}

export interface RecordingEntry {
  /** The copy of a file that the user gave. */
  fromFile?: true
  id: string
  filename: string
  filepath: string
  timestamp: number
  duration: number
  status: 'completed' | 'failed' | 'pending'
  provider: string
  transcription?: string
  error?: string
  size: number
  // ROUGH-FIRST on-demand cleanup result (v1.4 PR2) — additive, absent on
  // recordings that were never run through "Clean up". See recordingStore.ts.
  cleanedText?: string
  cleanedWith?: string
  // Context-aware tone (v1.5 Work Item B) — see recordingStore.ts's
  // RecordingEntry.recordedProcessName doc comment. Both optional/additive.
  recordedProcessName?: string
  recordedWindowTitle?: string
  // Group-conversation mode (multi-speaker transcription) — see
  // recordingStore.ts's RecordingEntry.segments doc comment. Both optional/
  // additive; absent on every plain recording.
  segments?: SpeakerSegment[]
  speakerNames?: Record<string, string>
  /** Id of a category. Empty in an update = none. */
  category?: string
  /** The program took the audio by itself, to make room. */
  audioRemoved?: 'space'
  /** What was transcribed, as long as the user's own version is shown. */
  originalText?: string
  editedAt?: number
  cleanedAt?: number
  /** Who got the audio (shared/audioTrail.ts). Absent = not known. */
  audioWentTo?: string[]
}

/** Mirrors src/main/dictation/conversation.ts's SpeakerSegment. */
export interface SpeakerSegment {
  speaker: string
  start: number
  end: number
  text: string
  /** What was transcribed, as long as the user's own version stands in `text`. */
  originalText?: string
}

export interface CleanupRequestOptions {
  /** Rule-based mode for the plain "Clean up (full/light)" menu item. Ignored
   * when templateId/customInstruction is set. */
  mode?: 'off' | 'light' | 'full'
  /** Id into settings.cleanupTemplates. Takes priority over `mode`. */
  templateId?: string
  /** Free-text instruction from the "Custom instruction..." field. Takes
   * priority over both `mode` and `templateId`. */
  customInstruction?: string
}

export interface CleanupRequestResult {
  text: string
  /** True only when the provider was reachable and produced a usable result.
   * False means fail-soft-to-raw — RecordingsPanel shows an inline
   * "AI unreachable — raw kept" hint rather than an error dialog. */
  ok: boolean
  cleanedWith: string
  /** There was no answer: it took too long, or the user cancelled. */
  stopped?: 'timeout' | 'cancelled'
}

/* ─── Full-text transcript search (recordings:search) ───
 * Renderer-facing mirror of src/main/searchService.ts's result shape. Kept as
 * its own copy here, same "preload owns its own types" convention as
 * RecordingEntry/AppSettings above — the renderer bundle must not pull in a
 * main-process module. Note there is deliberately NO `filepath`: results are
 * addressed by `recordingId` only. */
export type SearchSnippetSegment = { type: 'text' | 'match'; value: string }

export interface TranscriptSearchResult {
  recordingId: string
  filename: string
  timestamp: number
  duration: number
  provider: string
  status: 'completed' | 'failed' | 'pending'
  /** Bounded snippet from the ORIGINAL transcript, pre-split into plain and
   *  matched segments so the renderer can highlight without any HTML. */
  snippet: SearchSnippetSegment[]
  filenameMatched: boolean
  matchCount: number
  score: number
}

export interface DayDigest {
  text: string
  at: number
  by: string
  from: string[]
}

export type DaySortResult =
  | { status: 'done'; sorted: number }
  | { status: 'confirm'; recipient: string; count: number }
  | { status: 'error'; message: string }

export type DaySummaryResult =
  | { status: 'done'; digest: DayDigest }
  | { status: 'confirm'; recipient: string; count: number }
  | { status: 'error'; message: string }

export interface RecordingsAPI {
  openWindow: () => void
  list: () => Promise<RecordingEntry[]>
  get: (id: string) => Promise<RecordingEntry | null>
  save: (audioData: ArrayBuffer, metadata: { duration: number; provider: string; sessionId?: number }) => Promise<RecordingEntry>
  /** The history changed outside this window (a conversation finished, a recording was recovered). */
  onChanged: (callback: () => void) => () => void
  update: (id: string, updates: Partial<RecordingEntry>) => Promise<RecordingEntry | null>
  /** The user's own version of the text, or of one turn of a conversation. Null, and nothing changed, when `base` is not the text that stands there. */
  editText: (id: string, text: string, base: string, turn?: number) => Promise<RecordingEntry | null>
  /** When the oldest audio starts to be deleted to make room, or null. */
  roomMadeFrom: () => Promise<number | null>
  delete: (id: string) => Promise<boolean>
  /** Resolves with the count of files that could not be deleted (retried at startup). */
  deleteAll: (notepadToo?: boolean) => Promise<{ undeleted: number; plaintext?: boolean } | void>
  /** The notepad page of that day stays unless `pageToo`. */
  deleteByDate: (date: string, pageToo?: boolean) => Promise<void>
  /** Audio files of deleted recordings that another program holds: they go at the next start. */
  audioStillThere: () => Promise<number>
  getAudio: (id: string) => Promise<Buffer | null>
  /** `wav`: the same recording as WAV, needed when a local model is in the chain. */
  reprocess: (id: string, wav?: ArrayBuffer | null, only?: string) => Promise<RecordingEntry | null>
  /** Ends a transcription that reprocess started. */
  cancelReprocess: (id: string) => Promise<void>
  /** A sound file of the user, as a recording that waits for reprocess. */
  addFile: (bytes: ArrayBuffer, seconds: number) => Promise<RecordingEntry>
  /** The same for who saves no recordings: the sound is not written anywhere. cancelReprocess('file') ends it. */
  transcribeUnsaved: (bytes: ArrayBuffer, seconds: number, wav: ArrayBuffer | null) => Promise<{ text: string; inHistory: boolean }>
  /** The engines this recording could be transcribed with now. `on` = turned on in Providers, `goesTo` null = stays here. */
  engines: (id: string) => Promise<{ id: string; label: string; on: boolean; goesTo: string | null }[]>
  // ROUGH-FIRST on-demand cleanup (v1.4 PR2). See transcribe.ts's
  // cleanupOnDemand() for the main-process implementation this invokes —
  // NOTE: the ipcMain.handle('recordings:cleanup', ...) registration lives in
  // src/main/index.ts (analogous to the existing 'recordings:reprocess'
  // handler) and is NOT added here; wiring it up is a follow-up outside this
  // package's assigned files.
  cleanup: (id: string, options: CleanupRequestOptions) => Promise<CleanupRequestResult>
  /** The cleanup of this recording that is running now ends, and the text stays as it was. */
  cancelCleanup: (id: string) => Promise<void>
  /** Deletes the audio and keeps the text. False when there is no text. */
  deleteAudio: (id: string) => Promise<boolean>
  /** The user's own categories. */
  categories: () => Promise<{ id: string; label: string }[]>
  /** The id of the new one, or of the one with this name already. Null when it could not be made. */
  addCategory: (label: string) => Promise<string | null>
  removeCategory: (id: string) => Promise<void>
  /** The AI summaries of days, by YYYY-MM-DD. */
  digests: () => Promise<Record<string, DayDigest>>
  /** Summarizes a day, or a week ("week-" and its Monday), with the AI provider for cleanup. Asks first ('confirm') until `agreed` names the recipient. */
  summarizeDay: (day: string, agreed?: string) => Promise<DaySummaryResult>
  deleteDigest: (day: string) => Promise<void>
  /** The days (YYYY-MM-DD) with something on the notepad. */
  pageDays: () => Promise<string[]>
  /** What the user wrote that day. Rejects when the notepad cannot be opened. */
  page: (day: string) => Promise<string>
  /** `base` = the text that was changed. 'changed' = another window was faster, and nothing was stored. An empty text deletes the page. */
  savePage: (day: string, text: string, base: string) => Promise<'saved' | 'changed'>
  /** Puts a notepad that cannot be opened aside. Does nothing to one that can. */
  startNewNotepad: () => Promise<void>
  /** Lets the AI give a category to the recordings of a day that have none. Asks first, like summarizeDay. */
  sortDay: (day: string, agreed?: string) => Promise<DaySortResult>
  /** Asks where to save the text of one recording, or of a day (YYYY-MM-DD), and writes the file. */
  saveToFile: (scope: { id: string } | { day: string }) => Promise<'saved' | 'cancelled' | 'empty' | 'failed'>
  // Group-conversation mode: rename a raw speaker id to a user-chosen
  // display name — persists to RecordingEntry.speakerNames and recomputes
  // the labeled `transcription` text server-side.
  renameSpeaker: (id: string, speakerId: string, name: string) => Promise<RecordingEntry | null>
  /** Full-text search across every saved transcript. Case- and
   *  diacritics-insensitive (Polish text matches with or without ogonki).
   *  An empty/whitespace-only query resolves to [] without scanning storage. */
  search: (query: string) => Promise<TranscriptSearchResult[]>
}

export interface WhisperioError {
  category: string
  message: string
  provider: string
  timestamp: number
  rawError?: string
}

export interface ErrorAPI {
  onError: (callback: (error: WhisperioError) => void) => () => void
  getRecent: () => Promise<WhisperioError[]>
}

export interface WindowAPI {
  minimize: () => void
  maximize: () => void
  close: () => void
  getVersion: () => Promise<string>
}

export interface ServerStatus {
  status: 'stopped' | 'starting' | 'running' | 'error'
  model: string | null
  port: number
  error?: string
  platform: string
}

export interface ParakeetStatus {
  ready: boolean
  verified: boolean
  dir: string
  missing: string[]
  runtimeInstalled: boolean
}

export interface ParakeetAPI {
  status: () => Promise<ParakeetStatus>
  download: () => Promise<ParakeetStatus>
  cancel: () => Promise<boolean>
  delete: () => Promise<ParakeetStatus>
}

export interface ServerAPI {
  status: () => Promise<ServerStatus>
  /** Asks the person's own server, and nobody else, whether it can turn speech into text. No recording is sent. */
  check: (address: string, key: string, keyServer: string, model: string, quick?: 'alive' | 'silent') => Promise<{ ok: boolean; message: string; suggestion?: string; late?: boolean; unclear?: boolean; sentSound?: boolean }>
  start: (modelFilename: string) => Promise<ServerStatus>
  stop: () => Promise<ServerStatus>
  onStatusChanged: (callback: (status: ServerStatus) => void) => () => void
}

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'not-available'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface UpdaterState {
  status: UpdaterStatus
  currentVersion: string
  version?: string
  percent?: number
  bytesPerSecond?: number
  error?: string
  manualDownloadUrl?: string
  /** The newest release has no file for this system; the releases are not published for every system at once. */
  noFileForThisSystem?: boolean
}

export interface UpdaterAPI {
  getStatus: () => Promise<UpdaterState>
  check: () => Promise<UpdaterState>
  install: () => Promise<boolean>
  openReleases: () => Promise<void>
  onStatus: (callback: (state: UpdaterState) => void) => () => void
}

export interface GithubStatus {
  clientConfigured: boolean
  vaultAvailable: boolean
  connected: boolean
  user: string
  repo: string
  branch: string
}

export interface GithubConnectPrompt {
  userCode: string
  verificationUri: string
  expiresIn: number
}

export type GithubConnectPoll =
  | { status: 'authorized'; user: string }
  | { status: 'pending' }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'error'; message: string }

export interface GithubRepoSummary {
  fullName: string
  private: boolean
  defaultBranch: string
}

export interface GithubSyncResult {
  ok: true
  path: string
  keys: string[]
  notStored?: number
}

export interface GithubAPI {
  status: () => Promise<GithubStatus>
  connect: () => Promise<GithubConnectPrompt>
  poll: () => Promise<GithubConnectPoll>
  listRepos: () => Promise<GithubRepoSummary[]>
  selectRepo: (fullName: string, branch: string) => Promise<GithubStatus>
  disconnect: () => Promise<GithubStatus>
  push: () => Promise<GithubSyncResult>
  pull: () => Promise<GithubSyncResult>
}

// PACZKA METERING (v1.6): per-provider/per-month usage + estimated cost. See
// src/main/usageTracker.ts for the ProviderMonthlyUsage shape this mirrors.
export interface UsageMonthly {
  requests: number
  inputTokens: number
  outputTokens: number
  audioSeconds: number
  estimatedCostUsd: number
  credits: number
}

/** providerId -> "YYYY-MM" -> usage for that provider that month. */
export type UsageStore = Record<string, Record<string, UsageMonthly>>

export interface UsageAPI {
  get: () => Promise<UsageStore>
  reset: () => Promise<UsageStore>
}

// Context-aware tone (v1.5 Work Item B). No `getContext`/live-read call is
// exposed to the renderer at all — the renderer never touches active-win
// even indirectly; it only ever triggers the ONE explicit permission-request
// action from Settings. See context.ts's file header for the privacy
// contract this is scoped by.
export interface ContextAPI {
  /** "Enable window-title matching" button (Settings). Triggers the macOS
   * Screen Recording permission prompt (fail-soft if denied/unsupported) and
   * persists windowTitlePermissionEnabled: true. Returns the updated settings. */
  enableWindowTitleMatching: () => Promise<AppSettings>
}

export interface ConversationAPI {
  /** Whether a diarizing provider (ElevenLabs/Deepgram/AssemblyAI) is
   * currently configured — gates the Conversation record button. */
  available: () => Promise<boolean>
  /** Record a conversation. False when something else is already being recorded. */
  start: () => Promise<boolean>
  /** Pause or go on. Nothing is recorded in between. */
  pause: (on: boolean) => Promise<void>
  state: () => Promise<ConversationState>
  onState: (callback: (state: ConversationState) => void) => () => void
  /** Store a finished conversation; it is transcribed in the background. When it cannot be written,
   * partKept says whether a part of it is on disk and will be recovered at the next start. */
  save: (audioData: ArrayBuffer, metadata: { duration: number; sessionId?: number }) => Promise<{ saved: boolean; partKept: boolean }>
}

export interface ConversationState {
  active: boolean
  /** Moved by the pauses: the time since then is the length of the recording. */
  startedAt: number | null
  /** Set during a pause. */
  pausedAt?: number
}

export interface HistoryEncryptionStatus {
  enabled: boolean
  sealedOnDisk: boolean
  locked: boolean
  lockKind?: 'transient' | 'unrecoverable' | 'unavailable'
  vault: { ok: true } | { ok: false; reason: 'unavailable' | 'weak-backend' }
}

export type SetHistoryEncryptionResult =
  | { ok: true }
  | { ok: false; reason: 'unavailable' | 'weak-backend' | 'locked' }

export interface HistoryAPI {
  /** Encryption status of the saved-history index plus OS key-vault availability. */
  getEncryption: () => Promise<HistoryEncryptionStatus>
  /** Opt in/out of history encryption. Fails closed (flag stays unchanged) on any non-ok result. */
  setEncryption: (enabled: boolean) => Promise<SetHistoryEncryptionResult>
  /** Coarse state plus audio conversion progress (done of total files) for the Privacy panel. */
  getEncryptionStatus: () => Promise<HistoryEncryptionProgress>
  /** Locked history only: crypto-shred, delete the history files, encryption OFF. false = refused. */
  resetLocked: (opts?: { confirmDestroy?: boolean }) => Promise<{ ok: boolean; undeleted: number; plaintext?: boolean; needsConfirmDestroy?: boolean }>
}

export interface HistoryEncryptionProgress {
  state: 'off' | 'on' | 'migrating' | 'locked' | 'locked-transient' | 'unavailable'
  done: number
  total: number
}

export interface WhisperioAPI {
  /** The colours the page starts with, before the settings are there. */
  startLook: { theme?: string; accent?: string }
  dictation: DictationAPI
  settings: SettingsAPI
  recordings: RecordingsAPI
  history: HistoryAPI
  models: ModelsAPI
  server: ServerAPI
  parakeet: ParakeetAPI
  errors: ErrorAPI
  window: WindowAPI
  updater: UpdaterAPI
  github: GithubAPI
  usage: UsageAPI
  context: ContextAPI
  conversation: ConversationAPI
}

declare global {
  interface Window {
    api: WhisperioAPI
  }
}
