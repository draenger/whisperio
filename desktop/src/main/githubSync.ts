import { shell } from 'electron'
import { loadSettings, saveSettings, type AppSettings } from './settingsManager'
import { isSessionOnlyKey, unreadableKeys, getEffectiveSettings, saveSettingsWithKeys } from './secure/keyAccessor'
import {
  isVaultAvailable,
  sealForRepo,
  openFromRepo,
  saveGithubToken,
  loadGithubToken,
  hasGithubToken,
  clearGithubToken,
  hasDataKey,
  VaultLockedError
} from './secretVault'
import {
  isClientConfigured,
  startDeviceFlow,
  pollForToken,
  getAuthenticatedUser,
  listRepos,
  readRemoteBlob,
  writeRemoteBlob,
  type RepoSummary
} from './githubStore'

/**
 * Orchestrates the "connect GitHub → pick repo → sync secrets" feature.
 *
 * The only bytes that ever reach the repo are the AES-256-GCM envelope produced
 * by the local, Keychain-wrapped data key (see secretVault/secretCrypto). The
 * plaintext secrets and the data key never leave this machine, and the GitHub
 * token is stored Keychain-wrapped, never in settings.json.
 */

/** The settings fields that are actual secrets and get encrypted into the repo. */
const SECRET_KEYS = ['openaiApiKey', 'elevenlabsApiKey'] as const
type SecretKey = (typeof SECRET_KEYS)[number]

/** Path of the encrypted blob inside the user's chosen repo. */
const SECRET_PATH = 'whisperio/secrets.enc.json'

/** In-memory device-flow session (never persisted). */
interface DeviceFlowSession {
  deviceCode: string
  interval: number
  expiresAt: number
}
let activeFlow: DeviceFlowSession | null = null

export interface SyncStatus {
  clientConfigured: boolean
  vaultAvailable: boolean
  connected: boolean
  user: string
  repo: string
  branch: string
}

export function getStatus(): SyncStatus {
  const s = loadSettings()
  return {
    clientConfigured: isClientConfigured(),
    vaultAvailable: isVaultAvailable(),
    connected: hasGithubToken(),
    user: s.githubUser ?? '',
    repo: s.githubRepo ?? '',
    branch: s.githubBranch ?? ''
  }
}

export interface ConnectPrompt {
  userCode: string
  verificationUri: string
  expiresIn: number
}

/** True only for an https URL on github.com (the device-flow verification page). */
export function isGithubVerificationUri(uri: unknown): boolean {
  if (typeof uri !== 'string') return false
  try {
    const u = new URL(uri)
    return u.protocol === 'https:' && u.hostname === 'github.com' && !u.username && !u.password && !u.port
  } catch {
    return false
  }
}

/**
 * Kick off device flow: request a code, open the system browser to the
 * verification page, and hand the user-facing code back to the renderer. The
 * device_code itself stays in the main process.
 */
export async function beginConnect(): Promise<ConnectPrompt> {
  if (!isVaultAvailable()) {
    throw new Error('OS Keychain is unavailable — cannot store secrets securely. Connection blocked.')
  }
  const code = await startDeviceFlow()
  activeFlow = {
    deviceCode: code.deviceCode,
    interval: code.interval,
    expiresAt: Date.now() + code.expiresIn * 1000
  }
  // Open the real browser — device flow needs no embedded webview / redirect.
  // The URI comes from a network response: only ever open https://github.com.
  if (isGithubVerificationUri(code.verificationUri)) {
    await shell.openExternal(code.verificationUri).catch(() => {})
  } else {
    console.warn('[githubSync] refusing to open unexpected verification URI')
  }
  return {
    userCode: code.userCode,
    verificationUri: code.verificationUri,
    expiresIn: code.expiresIn
  }
}

export type ConnectPoll =
  | { status: 'authorized'; user: string }
  | { status: 'pending' }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'error'; message: string }

/**
 * Poll once for the token. On success the token is Keychain-wrapped and the
 * user's login cached (non-secret) for display. The renderer drives the loop,
 * respecting the returned cadence.
 */
export async function pollConnect(): Promise<ConnectPoll> {
  if (!activeFlow) return { status: 'error', message: 'No active connection attempt' }
  if (Date.now() > activeFlow.expiresAt) {
    activeFlow = null
    return { status: 'expired' }
  }
  const result = await pollForToken(activeFlow.deviceCode)
  switch (result.status) {
    case 'authorized': {
      saveGithubToken(result.token)
      activeFlow = null
      let login = ''
      try {
        login = (await getAuthenticatedUser(result.token)).login
      } catch {
        /* token is valid even if the profile call hiccups */
      }
      saveSettings({ githubUser: login })
      return { status: 'authorized', user: login }
    }
    case 'slow_down':
      activeFlow.interval = result.interval
      return { status: 'pending' }
    case 'pending':
      return { status: 'pending' }
    case 'expired':
      activeFlow = null
      return { status: 'expired' }
    case 'denied':
      activeFlow = null
      return { status: 'denied' }
    default:
      return { status: 'error', message: result.message }
  }
}

function requireToken(): string {
  const token = loadGithubToken()
  if (!token) throw new Error('Not connected to GitHub')
  return token
}

export async function listRepositories(): Promise<RepoSummary[]> {
  return listRepos(requireToken())
}

/** Persist the chosen repo (non-secret selection). */
export function selectRepo(fullName: string, branch: string): SyncStatus {
  saveSettings({ githubRepo: fullName, githubBranch: branch })
  return getStatus()
}

export function disconnect(): SyncStatus {
  clearGithubToken()
  saveSettings({ githubUser: '', githubRepo: '', githubBranch: '' })
  activeFlow = null
  return getStatus()
}

function collectSecrets(settings: AppSettings): Record<SecretKey, string> {
  const out = {} as Record<SecretKey, string>
  for (const k of SECRET_KEYS) out[k] = settings[k] ?? ''
  return out
}

/**
 * Thrown by pushSecrets when the repo already holds a sealed blob that the current local key
 * cannot open (or no local key exists at all). Overwriting would destroy the only copy that the
 * old key can still decrypt, so the push is refused unless the caller opts in via overwriteRemote.
 */
export class RemoteSealedWithOtherKeyError extends Error {
  readonly code = 'REMOTE_SEALED_WITH_OTHER_KEY'
  constructor() {
    super('The GitHub copy was sealed with a different key. Pull or remove it first.')
    this.name = 'RemoteSealedWithOtherKeyError'
  }
}

export interface PushOptions {
  /** Explicitly allow replacing a remote blob this device's key cannot open. Not wired to the UI. */
  overwriteRemote?: boolean
}

export interface SyncResult {
  ok: true
  path: string
  keys: string[]
  /** Pull: how many could not be stored, and are gone when the app is closed. */
  notStored?: number
}

/**
 * Encrypt the local secrets client-side and commit ONLY the ciphertext envelope
 * to the chosen repo. Never writes plaintext.
 */
export async function pushSecrets(opts: PushOptions = {}): Promise<SyncResult> {
  const token = requireToken()
  // Effective settings, not loadSettings(): since #19 the provider keys live in the OS
  // secure store and settings.json holds blanks, so loadSettings() would push empty keys
  // and overwrite the user's only remote copy.
  const settings = getEffectiveSettings()
  const repo = settings.githubRepo
  if (!repo) throw new Error('No repository selected')
  const branch = settings.githubBranch || undefined

  // An unreadable key looks like an empty one, and would replace the good copy in the repository.
  const unreadable: readonly string[] = unreadableKeys(settings)
  if (SECRET_KEYS.some((k) => unreadable.includes(k))) throw new Error('Some API keys on this computer cannot be read right now, so nothing was pushed. Please try again.')

  const payload = {
    schema: 'whisperio.secrets/1',
    updatedAt: new Date().toISOString(),
    secrets: collectSecrets(settings)
  }
  // Read the remote first: whether it can be opened decides if sealing (which would mint a key
  // when none exists) is safe at all.
  const existing = await readRemoteBlob(token, repo, SECRET_PATH, branch)
  if (existing && !opts.overwriteRemote) {
    // No local key file: sealing would mint a new key and orphan the remote copy. Never mint to probe.
    if (!hasDataKey()) throw new RemoteSealedWithOtherKeyError()
    try {
      openFromRepo(Buffer.from(existing.contentBase64 ?? '', 'base64').toString('utf-8'))
    } catch (err) {
      // A locked vault is a different, retryable problem; anything else means "not our key".
      if (err instanceof VaultLockedError) throw err
      // Vault unavailable (no OS keychain) is not a key mismatch either: report it as it is.
      if (!isVaultAvailable()) throw err
      throw new RemoteSealedWithOtherKeyError()
    }
  }

  // Seal (AES-256-GCM under the local Keychain-held key), then base64 for the
  // Contents API. The repo only ever sees the sealed envelope.
  const sealed = sealForRepo(JSON.stringify(payload))
  const contentBase64 = Buffer.from(sealed, 'utf-8').toString('base64')

  await writeRemoteBlob(
    token,
    repo,
    SECRET_PATH,
    contentBase64,
    `chore(whisperio): update encrypted secrets ${payload.updatedAt}`,
    existing?.sha,
    branch
  )
  return { ok: true, path: SECRET_PATH, keys: [...SECRET_KEYS] }
}

/**
 * Pull the ciphertext envelope from the repo, decrypt locally, and merge the
 * recovered secret fields back into settings.
 */
export async function pullSecrets(): Promise<SyncResult> {
  const token = requireToken()
  // Says so when the settings cannot be read, instead of "No repository selected".
  const settings = getEffectiveSettings('show')
  const repo = settings.githubRepo
  if (!repo) throw new Error('No repository selected')
  const branch = settings.githubBranch || undefined

  const blob = await readRemoteBlob(token, repo, SECRET_PATH, branch)
  if (!blob) throw new Error('No encrypted secrets found in the selected repository yet')

  const sealed = Buffer.from(blob.contentBase64, 'base64').toString('utf-8')
  const plaintext = openFromRepo(sealed)
  const parsed = JSON.parse(plaintext) as { secrets?: Partial<Record<SecretKey, string>> }
  const recovered = parsed.secrets ?? {}

  const patch: Partial<AppSettings> = {}
  for (const k of SECRET_KEYS) {
    // Push writes '' for every unset key: that means "nothing stored", not "clear the local one".
    if (typeof recovered[k] === 'string' && recovered[k]) patch[k] = recovered[k]
  }
  // Recovered provider keys must go through the key accessor (encrypted store / session-only),
  // never straight into settings.json as plaintext.
  saveSettingsWithKeys(patch)
  return { ok: true, path: SECRET_PATH, keys: Object.keys(patch), notStored: Object.keys(patch).filter(isSessionOnlyKey).length || undefined }
}
