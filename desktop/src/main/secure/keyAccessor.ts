import { loadSettings, saveSettings, areSettingsUnavailable, type AppSettings, type LoadedSettings } from '../settingsManager'
import {
  getKey,
  setKey,
  deleteKey,
  isEncryptionAvailable,
  isKeyUnreadable,
  isWeakLinuxBackend,
  hasWrappedEntries,
  dropWrappedEntry,
  readWeakBackendKeys,
  rewrapWeakEntries
} from './keyStore'
import { errName } from './errName'
import { PROVIDER_KEY_FIELDS } from '../../shared/providerKeyFields'

export { PROVIDER_KEY_FIELDS }

export type ProviderKeyField = (typeof PROVIDER_KEY_FIELDS)[number]

export const SECURE_STORAGE_UNAVAILABLE_MESSAGE =
  'Secure storage unavailable on this system; the key is kept for this session only.'

/** Appended on Linux, where the usual cause is a missing or locked keyring. */
export const SECURE_STORAGE_LINUX_HINT =
  'To save keys permanently, install and start a keyring (gnome-keyring or KWallet), unlock it, and restart Whisperio.'

function unavailableMessage(): string {
  return process.platform === 'linux'
    ? `${SECURE_STORAGE_UNAVAILABLE_MESSAGE} ${SECURE_STORAGE_LINUX_HINT}`
    : SECURE_STORAGE_UNAVAILABLE_MESSAGE
}

/**
 * Fail-closed session store: when OS secure storage is unavailable, newly
 * entered provider keys are NEVER written to disk. They live here (process
 * memory) until the app quits.
 */
const sessionKeys = new Map<ProviderKeyField, string>()

/** Delete a superseded wrapped store entry (ciphertext only; never writes plaintext). */
function dropStaleWrapped(field: ProviderKeyField): void {
  try {
    dropWrappedEntry(field)
  } catch (err) {
    console.error(`[Whisperio] could not drop stale wrapped key "${field}" (${errName(err)}).`)
  }
}

let secureStorageWarningListener: ((message: string) => void) | null = null

/** Main registers this to forward the warning to the renderer. */
export function setSecureStorageWarningListener(fn: ((message: string) => void) | null): void {
  secureStorageWarningListener = fn
}

/** Test helper. */
export function _resetSessionKeysForTests(): void {
  sessionKeys.clear()
}

const SETTINGS_UNREADABLE = 'Your settings cannot be read right now, so nothing was sent. Try again in a moment.'
const SETTINGS_DAMAGED = 'The settings file was damaged or is missing, so nothing was sent. Open Settings and check your providers.'

/**
 * Read the effective settings: settings.json with the key store overlaid on
 * top for the provider-key fields above (key store wins when it has a value
 * — see writeKeyField/migration below for how it gets there). This is the
 * ONE place every consumer that needs a provider key should read from —
 * transcribe.ts (STT provider construction + LLM `selectProvider` via
 * buildCleanupCandidates) and the `settings:load` IPC handler that feeds the
 * renderer. When OS secure storage is unavailable, or a field was never
 * migrated into it, the settings.json value passes through untouched — the
 * documented fallback for keys that were already on disk; new keys entered
 * while storage is unavailable are session-only (see saveSettingsWithKeys).
 */
export function getEffectiveSettings(use: 'send' | 'show' = 'send'): LoadedSettings {
  const settings = loadSettings()
  // Everything that sends something asks here first, so this is where it stops. Settings may show the new ones after a damage.
  if (settings.settingsUnknown === 'unreadable') throw new Error(SETTINGS_UNREADABLE)
  if (settings.settingsUnknown === 'damaged' && use === 'send') throw new Error(SETTINGS_DAMAGED)
  const sessionOverlay: Partial<AppSettings> = {}
  for (const [field, value] of sessionKeys) sessionOverlay[field] = value
  if (!isEncryptionAvailable()) {
    return sessionKeys.size === 0 ? settings : { ...settings, ...sessionOverlay }
  }
  const overlay: Partial<AppSettings> = {}
  for (const field of PROVIDER_KEY_FIELDS) {
    const stored = getKey(field)
    if (stored !== null) {
      overlay[field] = stored
    }
  }
  // Session keys (a write the key store refused) are newer than anything stored.
  return { ...settings, ...overlay, ...sessionOverlay }
}

export const KEY_NOT_DELETED =
  'The stored API keys could not be changed right now, so a key you removed may come back after a restart. Close other programs that may use the file, and remove the key again.'

/** Stored only until the app is closed, because the key store refused it. */
export const isSessionOnlyKey = (field: string): boolean => !!sessionKeys.get(field as ProviderKeyField)

/**
 * Keys that are stored but could not be read for `seen`. Settings show them as empty, and must not take that for
 * "removed". The file may be free again by now, so a stored key that `seen` lacks counts as well.
 */
export const unreadableKeys = (seen: AppSettings): ProviderKeyField[] =>
  PROVIDER_KEY_FIELDS.filter((f) => !sessionKeys.has(f) && isKeyUnreadable(f, !seen[f]))

/**
 * Write (or clear) a single provider-key field to the key store, with a
 * round-trip verification before reporting success. Returns true when the
 * key store is now the source of truth for this field (safe for the caller
 * to blank the settings.json copy); false when the caller should keep
 * relying on the settings.json copy (write/verify failed — never lose the
 * user's key over a key-store hiccup).
 *
 * Shared by both the migration step and the settings:save routing below so
 * they apply the exact same safety rule.
 */
function writeKeyField(field: ProviderKeyField, value: string): boolean {
  if (!value) {
    try {
      deleteKey(field)
      return true
    } catch (err) {
      console.error(`[Whisperio] failed to delete provider key "${field}" from the key store (${errName(err)}).`)
      return false
    }
  }
  try {
    setKey(field, value)
    const readBack = getKey(field)
    if (readBack === value) return true
    console.error(
      `[Whisperio] round-trip verification failed for provider key "${field}" — not stored in the key store.`
    )
    return false
  } catch (err) {
    console.error(`[Whisperio] failed to write provider key "${field}" to the key store (${errName(err)}).`)
    return false
  }
}

/**
 * Save settings from the renderer's `settings:save` call. Provider-key
 * fields present in `partial` are routed to the encrypted key store instead
 * of settings.json when OS secure storage is available (round-trip verified
 * before the settings.json copy is cleared — same rule as migration). Every
 * other field saves exactly as before via settingsManager.saveSettings.
 *
 * This is a deliberate design choice, not an oversight: the renderer <->
 * main IPC channel is local, same-trust-boundary process communication
 * (contextIsolation still applies, but there is no network hop) — so the
 * renderer keeps sending/receiving plaintext key values over IPC exactly as
 * it always has (AppSettings' shape is unchanged); only the value's resting
 * place on disk changes.
 */
export function saveSettingsWithKeys(partial: Partial<LoadedSettings>): LoadedSettings {
  // Refuse BEFORE touching the key store: if settings.json is locked the save below would be
  // refused, and keys written to the store now would be out of sync with the file.
  loadSettings()
  if (areSettingsUnavailable()) {
    throw new Error('Settings file could not be read; refusing to overwrite it. Try again shortly.')
  }
  // What the store refused earlier, a new key or a removal, is in memory only. Settings do not send it again, so try it here.
  if (isEncryptionAvailable()) partial = { ...Object.fromEntries(sessionKeys), ...partial }
  const jsonPatch: Partial<LoadedSettings> = { ...partial }
  if (isEncryptionAvailable()) {
    let sessionOnly = false
    let notDeleted = false
    let onDisk: AppSettings | null = null
    for (const field of PROVIDER_KEY_FIELDS) {
      if (!(field in partial)) continue
      const value = (partial[field] as string | undefined) ?? ''
      sessionKeys.delete(field)
      if (!value) {
        // Still stored: at least it is not used until the app is closed.
        if (!writeKeyField(field, value)) {
          sessionKeys.set(field, '')
          notDeleted = true
        }
        ;(jsonPatch as Record<string, unknown>)[field] = ''
        continue
      }
      if (!writeKeyField(field, value)) {
        onDisk ??= loadSettings()
        if (value === (onDisk[field] ?? '')) {
          // Unchanged legacy plaintext copy (its migration failed too): leave it where it is
          // and retry on the next launch. Blanking it here would lose the only persisted copy.
          delete (jsonPatch as Record<string, unknown>)[field]
          continue
        }
        // FAIL CLOSED: the key store refused the write (or the read-back did
        // not match). Never fall back to plaintext on disk; keep the key in
        // memory for this session and tell the renderer.
        sessionKeys.set(field, value)
        sessionOnly = true
      }
      // Routed to (or cleared from) the key store, or held in memory only:
      // either way settings.json must not keep the secret.
      ;(jsonPatch as Record<string, unknown>)[field] = ''
    }
    if (sessionOnly) {
      console.warn(
        '[Whisperio] OS secure storage write failed — provider key(s) kept in memory for this session only, not persisted.'
      )
      secureStorageWarningListener?.(unavailableMessage())
    }
    if (notDeleted) secureStorageWarningListener?.(KEY_NOT_DELETED)
    const saved = saveSettings(jsonPatch)
    return sessionKeys.size === 0 ? saved : { ...saved, ...Object.fromEntries(sessionKeys) }
  }
  // Storage unavailable. FAIL CLOSED: never persist a new secret in plaintext. Keep it in
  // memory for this session, tell the renderer, and log a warning.
  const onDisk = loadSettings()
  let sessionOnly = false
  for (const field of PROVIDER_KEY_FIELDS) {
    if (!(field in partial)) continue
    const value = (partial[field] as string | undefined) ?? ''
    if (value === '') {
      // Only a key that was present this session counts as an explicit clear; an empty
      // field for a key that failed to decrypt must not delete the recoverable entry.
      if (sessionKeys.delete(field)) dropStaleWrapped(field)
      continue // clearing is always safe to persist
    }
    if (value === (onDisk[field] ?? '')) {
      delete (jsonPatch as Record<string, unknown>)[field] // unchanged legacy value, nothing new to write
      continue
    }
    if (sessionKeys.get(field) !== value) {
      sessionKeys.set(field, value)
      sessionOnly = true
      dropStaleWrapped(field) // replaced: the old wrapped copy must not come back
    }
    // Never persist the new secret; also clear any legacy plaintext copy it replaces.
    ;(jsonPatch as Record<string, unknown>)[field] = ''

  }
  if (sessionOnly) {
    console.warn(
      '[Whisperio] OS secure storage unavailable — provider key(s) kept in memory for this session only, not persisted.'
    )
    secureStorageWarningListener?.(unavailableMessage())
  }
  const saved = saveSettings(jsonPatch)
  return sessionKeys.size === 0 ? saved : { ...saved, ...Object.fromEntries(sessionKeys) }
}

/**
 * One-time startup migration: move any non-empty provider-key plaintext
 * values out of settings.json and into the encrypted key store, verifying
 * each round-trip before clearing the settings.json copy (never dropped —
 * the field stays present, just set to ''). Idempotent: a field with
 * nothing left in settings.json (already migrated, or never set) is a
 * no-op, and a field whose round-trip verification failed is retried on the
 * next launch (its plaintext is deliberately left in place). Call once from
 * main's `app.whenReady()`, before any consumer reads settings.
 */
export function migrateProviderKeysToKeyStore(): void {
  if (!isEncryptionAvailable()) {
    console.log('[Whisperio] provider-key migration skipped — OS secure storage unavailable on this machine.')
    return
  }
  const settings = loadSettings()
  const patch: Partial<AppSettings> = {}
  let migratedCount = 0
  for (const field of PROVIDER_KEY_FIELDS) {
    const value = settings[field]
    if (!value) continue // nothing to migrate for this field
    if (writeKeyField(field, value)) {
      ;(patch as Record<string, unknown>)[field] = ''
      migratedCount++
    }
  }
  if (migratedCount > 0) {
    try {
      saveSettings(patch)
    } catch (err) {
      // settings.json locked between reads: the keys are already in the key store; the
      // plaintext copies are cleared on the next launch's migration. Log the code only.
      console.warn(`[Whisperio] provider-key migration: could not update settings.json (${(err as NodeJS.ErrnoException | null)?.code ?? 'unavailable'}); will retry next launch.`)
      return
    }
    console.log(`[Whisperio] provider-key migration: moved ${migratedCount} key(s) into OS secure storage.`)
  } else {
    console.log('[Whisperio] provider-key migration: nothing to migrate.')
  }
}

export const LINUX_KEYRING_WARNING =
  "No secure keyring found (GNOME Keyring/KWallet). Your API keys can't be stored securely; install/unlock a keyring, or re-enter keys each session."

function legacyPlaintextPresent(): boolean {
  const settings = loadSettings()
  return PROVIDER_KEY_FIELDS.some((f) => !!settings[f])
}

/**
 * Linux without a real keyring AND the user has keys that can no longer be
 * stored securely: a store entry wrapped earlier (1.5.x basic_text) or legacy
 * plaintext still in settings.json. Always false on Windows/macOS and whenever
 * a real keyring backend is in use.
 */
export function isLinuxKeyringIssue(): boolean {
  if (process.platform !== 'linux') return false
  try {
    if (!isWeakLinuxBackend()) return false
    return hasWrappedEntries() || legacyPlaintextPresent()
  } catch {
    return false
  }
}

/**
 * Session rescue (startup, Linux weak backend only): keys wrapped by an earlier
 * version are decrypted into the in-memory session map so dictation keeps
 * working this session. Never persisted: the wrapped store file and any legacy
 * plaintext copy in settings.json are left untouched (retry once a real keyring
 * exists). Legacy plaintext needs no rescue - getEffectiveSettings passes it
 * through. Returns the number of keys rescued from the wrapped store.
 */
export function rescueWeakLinuxKeys(): number {
  if (!isLinuxKeyringIssue()) return 0
  const settings = loadSettings()
  const wrapped = readWeakBackendKeys()
  let n = 0
  for (const field of PROVIDER_KEY_FIELDS) {
    const value = wrapped[field]
    if (!value || settings[field] || sessionKeys.has(field)) continue
    sessionKeys.set(field, value)
    n++
  }
  if (n > 0) console.log(`[Whisperio] kept ${n} provider key(s) in memory for this session (no secure keyring).`)
  return n
}

/**
 * Startup (Linux, real keyring now available): re-wrap entries that were
 * written under the weak basic_text backend. Never throws; never loses a key
 * (see keyStore.rewrapWeakEntries). Returns the number re-wrapped.
 */
export function rewrapWeakLinuxKeys(): number {
  try {
    return rewrapWeakEntries().rewrapped
  } catch (err) {
    console.error(`[Whisperio] weak-backend re-wrap failed (${errName(err)}).`)
    return 0
  }
}

/**
 * Show the keyring warning at most once per app version. `notify` shows the
 * OS notification. Returns true when it fired.
 */
export function maybeWarnLinuxKeyring(version: string, notify: (message: string) => void): boolean {
  if (!isLinuxKeyringIssue()) return false
  if (loadSettings().linuxKeyringWarningShownFor === version) return false
  notify(LINUX_KEYRING_WARNING)
  saveSettings({ linuxKeyringWarningShownFor: version })
  return true
}
