import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Notification, powerMonitor, session, shell, systemPreferences } from 'electron'
import { existsSync } from 'fs'
import path from 'path'
import { guard, guardOn, isTrustedAppUrl, MAX_TRANSCRIPTION, sanitizeRecordingUpdate } from './ipcValidation'
import { listenForMediaKeys, initDictation, cleanupDictation, reRegisterHotkeys, pauseHotkeys, resumeHotkeys, cliToggle, cliSend, cliStart, cliStop, cliCancel, startConversation, getConversationState, setConversationListener, getHotkeyStatus, setHotkeyListener, setMicSignListener, stopRecording, holdUnsavedAudio, audioFailed, setUnsavedActions, pauseConversation, acceptPiece, saidLive, setAllSaidListener, setupSeen } from './dictation'
import { shortReason } from '../shared/errorText'
import { releaseAudio, type UnsavedAudio } from './dictation/unsaved'
import { checkProviderKey, keyPageUrl } from './providerKeys'
import { keyFromWindow, keysFromWindow, settingsFromWindow, withoutKeys } from './secure/keysForWindows'
import { isSavedKey } from '../shared/savedKey'
import { checkOwnServer } from './serverCheck'
import { keyStates, noteKeyAnswer, rememberKnownKeys, setKeyStateListener, uncheckedKeys } from './keyStates'
import { appendDraft, deleteLeftoverDrafts, draftId, dropDictationDrafts, dropDraft, recoverLeftoverDrafts, rekeyOpenDrafts, releaseDraft, sealDrafts, INTERRUPTED_MESSAGE } from './recordingDrafts'
import { transcribeStoredConversation } from './conversationRecording'
import { addSoundFile, leftWaiting, transcribeUnsavedFile, UNSAVED_FILE } from './addFile'
import { cancelAllReprocess, cancelReprocess, reprocessRecording } from './reprocess'
import { saveNotes } from './noteFiles'
import { addCategory, customCategories, removeCategory } from './categories'
import { sortDay, summarizeDay } from './daySummary'
import { writeTemplate } from './templateWriter'
import { deletePage, eraseNotepad, pageDays, readPage, sealNotepad, startNewNotepad, writePage } from './notepad'
import { chosenProviders, enginesToPickFrom } from './stt/chosen'
import { clockLooksRight } from './clockGuard'
import { withCancel } from './stt/cancel'
import { parseControlArgv, hasUrlArg, createOpenUrlHandler, createUrlDispatcher, dispatchCliCommand, shouldRegisterProtocol } from './cliControl'
import { createTray, destroyTray, rebuildMenu, setTrayRecording } from './tray'
import { loadSettings, saveSettings, removeUnfinishedSettings, writeForOlderVersions, canReadSettingsNow, wereSettingsUnreadable, type LoadedSettings } from './settingsManager'
import { appId, removeOwnShortcut } from './appId'
import { startsWithSystem, applyLaunchAtStartup, handleStartupFailure } from './startupSettings'
import {
  unreadableKeys,
  getEffectiveSettings,
  saveSettingsWithKeys,
  setSecureStorageWarningListener,
  migrateProviderKeysToKeyStore,
  rescueWeakLinuxKeys,
  rewrapWeakLinuxKeys,
  maybeWarnLinuxKeyring,
  isLinuxKeyringIssue,
  LINUX_KEYRING_WARNING
} from './secure/keyAccessor'
import { errName } from './secure/errName'
import { isEncryptionAvailable as isKeyStoreAvailable } from './secure/keyStore'
import {
  transcribeAudio,
  getConfiguredDiarizingProvider,
  cancelRecordingsCleanup, handleRecordingsCleanup,
  type OnDemandCleanupRequest
} from './transcribe'
import { coerceWavArg } from './audioFormat'
import { transcriptText } from './dictation/conversation'
import { openSettingsWindow } from './settingsWindow'
import { getRecentErrors, notifyError, notifyInfo, setErrorClickHandler } from './errorHandler'
import { openRecordingsWindow } from './recordingsWindow'
import {
  deleteAudio,
  roomMadeFrom,
  setSpaceNoticeListener,
  tellAboutSpace,
  deleteDigest,
  editText,
  deleteOlderThan,
  saveTextOnly,
  forgetDeletedTexts,
  getDigests,
  getRecordings,
  getRecording,
  saveRecording,
  deleteRecording,
  deleteAllRecordings,
  audioStillThere, deleteRecordingsByDate,
  getRecordingAudio,
  resumeAudioMigration,
  updateRecording,
  failInterruptedRecordings,
  forgetWindowTitles,
  getHistoryEncryptionStatus,
  setHistoryEncryption,
  getEncryptionProgress,
  resetLockedHistory,
  sweepShreddedOrphans
} from './recordingStore'
import type { ShredReport } from './recordingStore'
import { isDataVaultAvailable } from './dataVault'
import { searchTranscripts } from './searchService'
import {
  getAvailableModels,
  getLocalModels,
  getCustomModels,
  downloadModel,
  downloadCustomModel,
  cancelDownload,
  deleteModel,
  setDownloadProgressCallback
} from './modelManager'
import {
  getParakeetModelStatus,
  downloadParakeetModel,
  cancelParakeetDownload,
  deleteParakeetModel
} from './stt/parakeetModel'
import { isParakeetRuntimeInstalled, parakeetAllowed, shutdownParakeet } from './stt/parakeet'
import {
  getServerStatus,
  startServer,
  stopServer,
  setServerStatusCallback,
  markServerUsed
} from './localServer'
import { initAutoUpdater, setUpdateChecksEnabled, getUpdateState, checkForUpdatesManual, installUpdate, RELEASES_URL } from './autoUpdater'
import {
  getStatus as githubGetStatus,
  beginConnect as githubBeginConnect,
  pollConnect as githubPollConnect,
  listRepositories as githubListRepositories,
  selectRepo as githubSelectRepo,
  disconnect as githubDisconnect,
  pushSecrets as githubPushSecrets,
  pullSecrets as githubPullSecrets
} from './githubSync'
import { estimateAudioSeconds, getUsage, resetUsage } from './usageTracker'
// Context-aware tone (v1.5 Work Item B). index.ts is the ONE place in main
// that decides WHEN to capture a live context snapshot (recording save time
// and live-dictation transcribe time) — context.ts itself never decides that,
// it only knows how. See context.ts's file header for the full privacy
// contract this depends on.
import { getActiveContext } from './context'

// Set app name and model ID so Windows notifications show "Whisperio"
app.setName('Whisperio')
app.setAppUserModelId(appId(app.isPackaged))
if (!app.isPackaged) app.on('quit', () => removeOwnShortcut(app.getPath('appData'), process.execPath, process.platform, (file) => shell.readShortcutLink(file).target))

// DEV/TEST ONLY: point Electron's userData dir at a disposable temp folder
// instead of the real user's settings.json/recordings/usage.json. Read ONLY
// when the app is not packaged (a real install can never hit this branch,
// even if the env var leaked into its environment somehow) — this exists so
// the Playwright click-test harness (desktop/e2e/*.spec.ts, see
// e2e/helpers.ts) can drive a fully isolated app instance per test without
// ever touching a developer's real config. Must run before anything reads
// app.getPath('userData') (settingsManager, recordingStore, usageTracker all
// resolve it lazily per-call, but set this as early as possible regardless).
if (!app.isPackaged && process.env['WHISPERIO_USER_DATA_DIR']) {
  app.setPath('userData', process.env['WHISPERIO_USER_DATA_DIR'])
}

// Electron 38+ defaults to --ozone-platform=auto, i.e. a native Wayland client on
// Wayland sessions, where globalShortcut needs a portal and the overlay's
// alwaysOnTop/positioning are ignored. Keep the Electron 34 behaviour (XWayland).
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform', 'x11')
}

// whisperio:// URL control state. Default OFF (fail closed): only `=== true` enables.
let urlSettings = { allow: false, start: false }
let screenLocked = false
function refreshUrlSettings(): void {
  const st = loadSettings()
  urlSettings = { allow: st.allowUrlControl === true, start: st.allowUrlStart === true }
}
// Registered only when URL control is on and (packaged or WHISPERIO_DEV_PROTOCOL=1), so a dev
// run never takes over HKCU\Software\Classes\whisperio; removed again when turned off.
function syncProtocolRegistration(): void {
  try {
    if (shouldRegisterProtocol({ isPackaged: app.isPackaged, devEnv: process.env.WHISPERIO_DEV_PROTOCOL, allowUrlControl: urlSettings.allow })) {
      if (process.defaultApp && process.argv[1]) {
        app.setAsDefaultProtocolClient('whisperio', process.execPath, [path.resolve(process.argv[1])])
      } else {
        app.setAsDefaultProtocolClient('whisperio')
      }
    } else if (app.isPackaged || process.env.WHISPERIO_DEV_PROTOCOL === '1') {
      app.removeAsDefaultProtocolClient('whisperio')
    }
  } catch (err) {
    console.warn('[Whisperio] could not sync whisperio:// protocol:', err instanceof Error ? err.message : err)
  }
}

// Prevent multiple instances — if another instance is already running, focus it
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  // Cold start with a control flag: the app starts normally and the command is
  // deliberately ignored (never auto-record on launch).
  const cliApi = { toggle: cliToggle, start: cliStart, stop: cliStop, cancel: cliCancel, send: cliSend }
  // Cached URL-control settings (fail closed); refreshed on settings save.
  refreshUrlSettings()
  const dispatchUrl = createUrlDispatcher({
    isAllowed: () => urlSettings.allow === true,
    isStartAllowed: () => urlSettings.start === true,
    isLocked: () => screenLocked,
    api: cliApi,
    log: (m) => console.log(`[Whisperio] ${m}`)
  })
  const coldStart = parseControlArgv(process.argv)
  if (coldStart) {
    console.log(`[Whisperio] control command "${coldStart.cmd}" ignored on cold start (app was not running)`)
  }
  // whisperio:// links (registered only when allowed and packaged, see syncProtocolRegistration).
  // Windows/Linux deliver them in argv (above / second-instance);
  // macOS fires open-url, which must be registered before 'ready'. An open-url
  // before ready is a cold start and is ignored, same rule as the CLI flags.
  syncProtocolRegistration()
  app.on('open-url', createOpenUrlHandler({
    isReady: () => app.isReady(),
    dispatch: dispatchUrl,
    log: (m) => console.log(`[Whisperio] ${m}`)
  }))
  app.on('second-instance', (_event, argv) => {
    const ctl = parseControlArgv(argv)
    if (ctl) {
      // CLI/URL control (Stream Deck / scripts): act, do not steal focus.
      if (ctl.viaUrl) dispatchUrl(ctl.cmd)
      else dispatchCliCommand(ctl.cmd, cliApi)
      return
    }
    // A rejected/malformed whisperio: link must not pop the settings window either.
    if (hasUrlArg(argv)) return
    // User tried to launch a second instance - show settings window
    openSettingsWindow()
  })
}

function sendToAllWindows(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, ...args)
  }
}

function announceRecovered(): void {
  sendToAllWindows('recordings:changed')
  notifyInfo('Recording recovered', 'It was interrupted before it was transcribed. You will find it in Recordings.')
}

/** Before the first audio is deleted to make room. Recordings shows the same until then. */
function announceSpace(from: number): void {
  sendToAllWindows('recordings:changed')
  const day = new Date(from).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
  notifyInfo('Little room is left for the audio of your recordings', `Above 2 GB Whisperio deletes the oldest audio, but not before ${day}. The texts stay. See Recordings.`)
}

/**
 * As the user set it in Audio. At start and then once a day, but never with a choice made since the start: a
 * wrong one can still be changed. And never right after the clock jumped.
 */
const retentionChoice = (): string => { const s = loadSettings(); return `${s.deleteAfterDays} ${s.deleteAfterWhat}` }
let retentionAtStart = ''
async function deleteOldRecordings(): Promise<void> {
  const clockIsFine = clockLooksRight(Date.now())
  const { deleteAfterDays, deleteAfterWhat } = loadSettings()
  if (!clockIsFine || deleteAfterDays <= 0 || retentionChoice() !== retentionAtStart) return
  if ((await deleteOlderThan(deleteAfterDays, deleteAfterWhat)) > 0) sendToAllWindows('recordings:changed')
}

/** Safety copies that could not be deleted count too, and some of them can be played. */
const withDraftsLeft = <T extends ShredReport>(report: T, left: number): T =>
  left === 0 ? report : { ...report, undeleted: report.undeleted + left, plaintext: true }

const storedSettings = (): LoadedSettings => getEffectiveSettings('show')

/** So that a wrong key is not "Ready" after the next start. */
function storeUncheckedKeys(): void {
  try {
    const settings = getEffectiveSettings('show')
    rememberKnownKeys(settings)
    const now = uncheckedKeys(settings)
    if (now.join() !== settings.uncheckedKeys.join()) saveSettings({ uncheckedKeys: now })
  } catch (err) {
    console.error('[Whisperio] It was not stored which keys are unchecked:', (err as Error).name)
  }
}

/** What the last run could not finish: safety copies become recordings, "Processing..." becomes a retry. */
async function recoverLastRun(): Promise<void> {
  try {
    const stuck = await failInterruptedRecordings(INTERRUPTED_MESSAGE)
    await forgetWindowTitles()
    await forgetDeletedTexts()
    const recovered = await recoverLeftoverDrafts()
    if (recovered > 0) announceRecovered()
    else if (stuck > 0) sendToAllWindows('recordings:changed')
    await deleteOldRecordings()
    await tellAboutSpace()
  } catch (err) {
    // Locked or unreadable history: nothing was touched, the next start tries again.
    console.error('[Whisperio] Recovery postponed:', (err as Error).name)
  }
}

// Whisperio only ever loads its own bundled renderer HTML: a file:// URL inside
// out/renderer, or the Vite dev-server URL (ELECTRON_RENDERER_URL) in dev.
// Anything else (remote http(s), an injected iframe, an OAuth redirect) is
// untrusted and must NOT silently receive microphone/device permissions.
function isInternalUrl(url: string | undefined | null): boolean {
  return isTrustedAppUrl(url, process.env['ELECTRON_RENDERER_URL'])
}

app.whenReady().then(() => {
  // This process only passed its command line on. The running one owns the profile: its drafts, history,
  // keys and hotkeys must not be touched while this one is on its way out.
  if (!gotSingleInstanceLock) return

  // Checked before anything below can create the file.
  const firstRun = !existsSync(path.join(app.getPath('userData'), 'settings.json'))

  // Screen-lock state for URL gating (start-class URL commands are ignored while locked).
  powerMonitor.on('lock-screen', () => { screenLocked = true })
  powerMonitor.on('unlock-screen', () => { screenLocked = false })
  // The spell checker would download dictionaries from a Google server.
  // Switching it off is not enough: it still fetches one for every language in the list.
  // Every session, not only the default one: the updater makes its own.
  const noSpellChecker = (s: Electron.Session): void => {
    s.setSpellCheckerLanguages([])
    s.setSpellCheckerEnabled(false)
  }
  noSpellChecker(session.defaultSession)
  app.on('session-created', noSpellChecker)

  // Grant media (microphone) permission ONLY to our own renderer windows.
  // Fail closed for any other origin so a future remote/iframe navigation can't
  // silently obtain mic access.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media' && isInternalUrl(webContents?.getURL())) {
      callback(true)
    } else {
      callback(false)
    }
  })

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission !== 'media') return false
    // Prefer the live webContents URL; fall back to the requesting origin.
    const url = webContents?.getURL() || requestingOrigin
    return isInternalUrl(url)
  })

  // The app uses no WebHID/WebSerial/WebUSB — deny all device permissions
  // rather than the previous fail-open `() => true`.
  session.defaultSession.setDevicePermissionHandler(() => false)

  // Block any attempt to navigate a window to an external origin, or to open a
  // new window — defence in depth so untrusted content can never gain a
  // foothold (and thus never reach the permission grants above).
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, navigationUrl) => {
      if (!isInternalUrl(navigationUrl)) {
        event.preventDefault()
        console.warn(`[Whisperio] Blocked navigation to external URL: ${navigationUrl}`)
      }
    })
    contents.setWindowOpenHandler(({ url }) => {
      console.warn(`[Whisperio] Blocked window.open to: ${url}`)
      return { action: 'deny' }
    })
  })

  // Allow getDisplayMedia to capture system audio without a picker dialog
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        if (sources.length > 0) {
          callback({ video: sources[0], audio: 'loopback' })
        } else {
          callback({})
        }
      })
      .catch((err) => {
        // getSources can reject (Wayland, denied screen-recording permission on
        // macOS, transient failures). Without this catch the renderer's
        // getDisplayMedia promise never settles and the overlay hangs in
        // "recording" until the 60s safety timer fires, plus an
        // UnhandledPromiseRejection is logged. Hand back an empty response so
        // the dictation state machine fails fast with a clear error instead.
        console.error('[Whisperio] desktopCapturer.getSources failed:', err)
        callback({})
      })
  })

  removeUnfinishedSettings()
  // One-time, idempotent migration: move any plaintext provider API keys
  // sitting in settings.json into the OS-secure-storage-backed key store
  // (see secure/keyAccessor.ts). Must run before anything below reads
  // settings, and before the settings:load/settings:save IPC handlers are
  // registered, so the renderer never observes the pre-migration state.
  try {
    migrateProviderKeysToKeyStore()
  } catch (err) {
    console.error('[Whisperio] provider-key migration failed (' + ((err as NodeJS.ErrnoException | null)?.code ?? 'unknown') + '); continuing startup.')
  }
  writeForOlderVersions()
  // Linux without a keyring: keep earlier-wrapped keys usable in memory and
  // warn once per app version (no-op on Windows/macOS).
  try {
    rescueWeakLinuxKeys()
    rewrapWeakLinuxKeys()
    maybeWarnLinuxKeyring(app.getVersion(), (message) => {
      if (Notification.isSupported()) new Notification({ title: 'Whisperio', body: message }).show()
    })
  } catch (err) {
    console.error(`[Whisperio] Linux keyring rescue/warning failed (${errName(err)}).`)
  }

  // Apply auto-launch setting (uses Windows Registry HKCU\...\Run)
  // Skip in dev mode — process.execPath points to bare electron.exe which
  // creates a bogus "Electron" autostart entry instead of "Whisperio".
  // Skipped while settings.json is locked/unreadable (defaults must not re-enable autostart).
  const isPackaged = app.isPackaged
  applyLaunchAtStartup(app, isPackaged, process.execPath)

  // Register settings IPC handlers. load/save go through the key-accessor
  // (secure/keyAccessor.ts) rather than settingsManager directly, so
  // provider API keys are composed with the encrypted key store — see that
  // module's doc comment. The windows never get a stored key, only how it
  // ends (secure/keysForWindows.ts).
  setSecureStorageWarningListener((message) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings:secure-storage-warning', message)
    }
  })
  ipcMain.handle('settings:load', guard(() => {
    const settings = getEffectiveSettings('show')
    rememberKnownKeys(settings)
    return { ...withoutKeys(settings), unreadableKeys: unreadableKeys(settings) }
  }))
  ipcMain.handle('settings:save', guard((_event, incoming) => {
    // encryptHistory is owned by history:encryption:set (which proves the key works and rewrites the
    // index). The generic setter must never flip it, so drop it from whatever the renderer sent.
    const newSettings = settingsFromWindow(incoming as Parameters<typeof saveSettingsWithKeys>[0], storedSettings)
    delete newSettings.encryptHistory
    delete (newSettings as { unreadableKeys?: unknown }).unreadableKeys
    // Who the user agreed to send a day to. Only the answer to that question may change it (daySummary.ts).
    delete newSettings.summaryRecipient
    delete newSettings.sortRecipient
    delete newSettings.uncheckedKeys
    const checksOn = (s: LoadedSettings): boolean => !s.settingsUnknown && s.checkForUpdates !== false
    const before = loadSettings()
    const prevChecks = checksOn(before)
    const saved = saveSettingsWithKeys(newSettings)
    if (saved.saveRecordings === false) dropDictationDrafts()
    storeUncheckedKeys()
    if ('allowUrlControl' in newSettings || 'allowUrlStart' in newSettings) {
      refreshUrlSettings()
      syncProtocolRegistration()
    }
    // Only touch the update schedule when the flag actually changed (a settings save for any
    // other reason that merely carries the field must not restart the timers).
    if ('checkForUpdates' in newSettings && checksOn(saved) !== prevChecks) {
      setUpdateChecksEnabled(checksOn(saved))
    }
    // The form sends every field each time. Only the person's own change here may touch the switch of Windows.
    if (isPackaged && saved.startupAsked && (saved.launchAtStartup !== before.launchAtStartup || !before.startupAsked)) {
      app.setLoginItemSettings({
        openAtLogin: saved.launchAtStartup,
        path: process.execPath,
      })
    }
    // The form sends every field each time; only a real change may touch the registered hotkeys.
    const hotkeys = ['dictationHotkey', 'dictateAndSendHotkey', 'outputRecordingHotkey', 'commandHotkey'] as const
    if (hotkeys.some((key) => saved[key] !== before[key])) {
      reRegisterHotkeys()
    }
    rebuildMenu() // it shows "Hold to talk"
    return withoutKeys(saved)
  }))
  // Tells the renderer whether OS secure storage is usable, so it can show
  // an honest hint next to API key fields ("keys are encrypted..." vs.
  // "...unavailable, new keys are kept for this session only"). Never gates
  // any functionality — keys entered while storage is unavailable still work
  // for the session, they are just not persisted (fail closed).
  ipcMain.handle('settings:startsWithSystem', guard(() => startsWithSystem(app, isPackaged, process.platform, process.execPath)))
  ipcMain.handle('settings:openStartupApps', guard(async () => {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:startupapps')
  }))
  ipcMain.handle('settings:linuxKeyringWarning', guard(() => (isLinuxKeyringIssue() ? LINUX_KEYRING_WARNING : null)))
  // Device names are hidden until the app may use the microphone. Ask for that, without opening it.
  ipcMain.handle('settings:askMicrophoneAccess', guard(() =>
    process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true
  ))
  ipcMain.handle('providers:checkKey', guard(async (_e, provider: unknown, sent: unknown) => {
    const key = keyFromWindow(sent, `${String(provider)}ApiKey`, storedSettings)
    const answer = await checkProviderKey(provider, key)
    if (answer.ok !== null) noteKeyAnswer(String(provider), key, answer.ok ? 'accepted' : 'refused')
    return answer
  }))
  ipcMain.handle('providers:keyStates', guard((_e, keys: unknown) => keyStates(keysFromWindow(keys, storedSettings))))
  setKeyStateListener(() => {
    sendToAllWindows('providers:key-states')
    storeUncheckedKeys()
  })
  ipcMain.handle('providers:openKeyPage', guard(async (_e, provider: unknown) => {
    const url = keyPageUrl(provider)
    if (url) await shell.openExternal(url)
  }))
  ipcMain.handle('cleanup:writeTemplate', guard((_e, description: unknown, goesTo: unknown) => writeTemplate(description, goesTo)))
  ipcMain.handle('hotkeys:status', guard(() => getHotkeyStatus()))
  setHotkeyListener((st) => sendToAllWindows('hotkeys:changed', st))
  ipcMain.handle('settings:keyStorageAvailable', guard(() => isKeyStoreAvailable()))

  // Pause/resume hotkeys during shortcut recording in settings
  // If the window closes in the middle, nobody is left to ask for the resume.
  let pausedBy: Electron.WebContents | null = null
  const resumePaused = (): void => {
    pausedBy?.removeListener('destroyed', resumePaused)
    pausedBy = null
    resumeHotkeys()
  }
  ipcMain.on('hotkeys:pause', guardOn((event) => {
    pausedBy?.removeListener('destroyed', resumePaused)
    pausedBy = event.sender
    pausedBy.once('destroyed', resumePaused)
    pauseHotkeys()
    const sender = event.sender
    listenForMediaKeys((key) => { if (!sender.isDestroyed()) sender.send('hotkeys:media-key', key) })
  }))
  ipcMain.on('hotkeys:resume', guardOn(() => resumePaused()))

  // Context-aware tone (v1.5 Work Item B): explicit opt-in for window-title
  // matching. Only ever invoked by the "Enable window-title matching" button
  // in Settings (a direct user gesture) — this is deliberately the ONE place
  // that ever calls getActiveContext({ includeWindowTitle: true }), which is
  // what actually triggers the macOS Screen Recording permission prompt.
  // Fail-soft: even if the OS denies/can't show the prompt, the setting still
  // flips on — future getActiveContext() calls just keep getting title: ''
  // (see context.ts), never worse than the processName-only default.
  ipcMain.handle('context:enableWindowTitleMatching', guard(async () => {
    await getActiveContext({ includeWindowTitle: true }).catch(() => null)
    return withoutKeys(saveSettings({ windowTitlePermissionEnabled: true }))
  }))

  // GitHub secret-store IPC handlers. All GitHub network I/O + the token + the
  // encryption key stay in the main process; the renderer only ever sees status,
  // the device user-code, repo names, and success/failure — never the token or
  // any plaintext secret in transit to the repo.
  ipcMain.handle('github:status', guard(() => githubGetStatus()))
  ipcMain.handle('github:connect', guard(() => githubBeginConnect()))
  ipcMain.handle('github:poll', guard(() => githubPollConnect()))
  ipcMain.handle('github:listRepos', guard(() => githubListRepositories()))
  ipcMain.handle('github:selectRepo', guard((_e, fullName: string, branch: string) =>
    githubSelectRepo(fullName, branch)
  ))
  ipcMain.handle('github:disconnect', guard(() => githubDisconnect()))
  ipcMain.handle('github:push', guard(() => githubPushSecrets()))
  ipcMain.handle('github:pull', guard(() => githubPullSecrets()))

  // Usage/cost metering IPC handlers (PACZKA METERING v1.6)
  ipcMain.handle('usage:get', guard(() => getUsage()))
  ipcMain.handle('usage:reset', guard(() => resetUsage()))

  const secondsOf = (clip: UnsavedAudio): number => Math.round(clip.seconds || estimateAudioSeconds(clip.audio.buffer, clip.audio.filename))
  /** With what was pasted while the person spoke. */
  const wholeText = (clip: UnsavedAudio, text: string): string => [clip.before, text.trim()].filter(Boolean).join(' ')
  /** For who keeps no recordings, but wants the text in the history. */
  const keepOnlyText = async (text: string, duration: number, audioWentTo: string[]): Promise<void> => {
    const settings = loadSettings()
    if (settings.saveRecordings || !settings.keepText || !text) return
    const provider = chosenProviders(settings)[0] ?? 'openai'
    // The text is pasted either way.
    await saveTextOnly({ text, duration, provider, audioWentTo })
      .then(() => sendToAllWindows('recordings:changed'))
      .catch((err) => {
        console.error('[Whisperio] The text was not added to the history:', err instanceof Error ? err.name : 'Error')
        notifyInfo('Not in the history', 'The text was transcribed, but it could not be added to the history.')
      })
  }
  setAllSaidListener((text, places, seconds) => void keepOnlyText(text, Math.round(seconds), places))
  /** A dictation without a copy in the history. When it gives no text, the audio waits on the bar. */
  const transcribeUnsaved = async (clip: UnsavedAudio, session: number | undefined): Promise<string> => {
    const held = session !== undefined && holdUnsavedAudio(session, clip)
    try {
      const text = await withCancel(session, () => transcribeAudio(clip.audio.buffer, clip.audio.filename, clip.context, clip.wav, {
        fromDictation: true,
        kept: held ? 'bar' : false,
        onAsk: (place) => { if (!clip.wentTo.includes(place)) clip.wentTo.push(place) }
      }))
      if (session !== undefined) releaseAudio(session)
      if (text.trim()) await keepOnlyText(wholeText(clip, text), secondsOf(clip), clip.wentTo)
      return text
    } catch (err) {
      if (session !== undefined) audioFailed(session, shortReason(err))
      throw err
    }
  }
  /** One that is in the history. The window that recorded it notes there how the first try ended. */
  const transcribeSaved = async (clip: UnsavedAudio, session: number | undefined): Promise<string> => {
    if (session !== undefined) holdUnsavedAudio(session, clip)
    try {
      const text = await withCancel(session, () => transcribeAudio(clip.audio.buffer, clip.audio.filename, clip.context, clip.wav, { fromDictation: true, kept: true, recordingId: clip.recordingId }))
      if (session !== undefined) releaseAudio(session)
      return text
    } catch (err) {
      if (session !== undefined) audioFailed(session, shortReason(err))
      throw err
    }
  }
  setUnsavedActions({
    transcribe: async (clip, session) => {
      if (!clip.recordingId) return transcribeUnsaved(clip, session)
      const text = await transcribeSaved(clip, session)
      const whole = wholeText(clip, text)
      const heard = !!whole
      await updateRecording(clip.recordingId, { status: 'completed', transcription: whole, error: heard ? undefined : 'No speech was recognised' })
        .catch((err) => console.error('[Whisperio] The text was not added to the recording:', err instanceof Error ? err.name : 'Error'))
      sendToAllWindows('recordings:changed')
      return text
    },
    outdated: (clip) => {
      const entry = getRecording(clip.recordingId!)
      return !entry || entry.status === 'completed'
    },
    // Only after a click on Save.
    save: async (clip) => {
      try {
        await saveRecording(clip.audio.buffer, {
          duration: secondsOf(clip),
          provider: chosenProviders(loadSettings())[0] ?? 'openai',
          timestamp: clip.at,
          status: 'failed',
          error: 'Not transcribed yet. Choose Transcribe again.',
          audioWentTo: clip.wentTo,
          ...(clip.context ? { recordedProcessName: clip.context.processName, recordedWindowTitle: clip.context.windowTitle } : {})
        })
      } catch (err) {
        console.error('[Whisperio] The recording was not saved:', err instanceof Error ? err.name : 'Error')
        notifyError('Recording not saved', 'It could not be added to the history. Check that the disk is not full. It still waits on the bar.', 'audio')
        return false
      }
      sendToAllWindows('recordings:changed')
      notifyInfo('Recording saved', 'You will find it in Recordings. Choose Transcribe again there.')
      return true
    }
  })

  // Register transcription IPC handler
  ipcMain.handle('dictation:transcribe', guard(async (_event, audioBuffer: Buffer, filename: string, wavArg?: unknown, recordingId?: unknown, sessionId?: unknown) => {
    // Reset the local whisper-server idle clock so an actively-used server is
    // not reclaimed by the idle sweep mid-session (no-op when it's not running).
    markServerUsed()
    // Context-aware tone (v1.5 Work Item B): captured HERE, right as the live
    // dictation pipeline picks up the just-recorded audio — this is "the
    // moment of dictating", not a later on-demand click. Gated on
    // contextAwareTone so the active-win call (and any permission surface it
    // implies) only ever happens when the feature is actually on.
    const settings = loadSettings()
    const context = settings.contextAwareTone
      ? await getActiveContext({ includeWindowTitle: settings.windowTitlePermissionEnabled })
      : null
    // Additive: optional WAV rendition for whisper.cpp only (see audioFormat.ts).
    const wavBuffer = coerceWavArg(wavArg)
    const wav = wavBuffer ? { buffer: wavBuffer, filename: 'audio.wav' } : null
    const session = typeof sessionId === 'number' ? sessionId : undefined
    const said = saidLive(session)
    const clip: UnsavedAudio = { audio: { buffer: audioBuffer, filename }, wav, context, at: Date.now(), seconds: 0, wentTo: said?.places ?? [], ...(said?.text ? { before: said.text } : {}) }
    return typeof recordingId === 'string' ? transcribeSaved({ ...clip, recordingId }, session) : transcribeUnsaved(clip, session)
  }))

  // One piece of a dictation that goes on. Its text is pasted from hotkeyManager.
  ipcMain.handle('dictation:live-piece', guard((_event, sessionId: unknown, audio: Buffer, wavArg: unknown) =>
    acceptPiece(Number(sessionId), async ({ cancelKey, onAsk, context }) => {
      markServerUsed()
      const settings = loadSettings()
      const tone = await context(async () => (settings.contextAwareTone ? getActiveContext({ includeWindowTitle: settings.windowTitlePermissionEnabled }) : null))
      const wav = coerceWavArg(wavArg)
      return withCancel(cancelKey, () => transcribeAudio(Buffer.from(audio), 'audio.webm', tone, wav ? { buffer: wav, filename: 'audio.wav' } : null, { fromDictation: true, quiet: true, onAsk }))
    })
  ))

  ipcMain.on('settings:openTab', guardOn((_e, tab: unknown) => {
    setupSeen()
    if (tab === 'providers' || tab === 'audio') openSettingsWindow(tab)
  }))
  setErrorClickHandler((tab) => openSettingsWindow(tab))

  // Renderer-reported capture failures (e.g. no usable microphone) -> toast
  ipcMain.handle('dictation:error', guard((_event, title: string, body: string) => {
    notifyError(String(title).slice(0, 100), String(body).slice(0, 300), 'audio')
  }))

  // Register error IPC handler
  ipcMain.handle('errors:getRecent', guard(() => getRecentErrors()))

  // Recording store IPC handlers
  ipcMain.on('recordings:openWindow', guardOn(() => openRecordingsWindow()))
  ipcMain.handle('history:encryption:get', guard(() => ({
    ...getHistoryEncryptionStatus(),
    vault: isDataVaultAvailable()
  })))
  ipcMain.handle('history:encryption:set', guard(async (_e, enabled: unknown) => {
    // The notepad first: when it cannot be encrypted, the switch must not say that everything is.
    if (enabled === true && !sealNotepad(true)) {
      sealNotepad()
      return { ok: false, reason: 'unavailable' }
    }
    const res = await setHistoryEncryption(enabled === true).finally(() => sealNotepad())
    const readable = res.ok && enabled === true ? sealDrafts() : 0
    // Convert existing audio in the background (idempotent, resumable); never blocks the toggle.
    if (res.ok) void resumeAudioMigration()
    return res.ok && readable > 0 ? { ...res, plainBackupsLeft: (res.plainBackupsLeft ?? 0) + readable } : res
  }))
  ipcMain.handle('history:encryption:status', guard(() => getEncryptionProgress()))
  // Locked-history recovery: crypto-shred + start fresh. Refuses unless history is really locked.
  ipcMain.handle('history:reset', guard(async (_e, opts?: { confirmDestroy?: boolean }) => {
    const report = await resetLockedHistory(opts?.confirmDestroy === true)
    if (report.ok) sealNotepad() // the reset turns encryption off
    return report.ok ? withDraftsLeft(report, deleteLeftoverDrafts()) : report
  }))
  // Resume an interrupted audio migration (quit/crash mid-job) once at startup.
  try { sweepShreddedOrphans() } catch { /* best-effort */ }
  void resumeAudioMigration()
  try { sealNotepad() } catch { /* the folder cannot be read; the next start tries again */ }
  retentionAtStart = retentionChoice()
  setSpaceNoticeListener(announceSpace)
  void recoverLastRun()
  setInterval(() => { deleteOldRecordings().catch((err) => console.error('[Whisperio] Old recordings were not deleted:', (err as Error).name)) }, 86_400_000)
  ipcMain.handle('recordings:list', guard(() => getRecordings()))
  ipcMain.handle('recordings:get', guard((_e, id: string) => getRecording(id)))
  ipcMain.handle('recordings:save', guard(async (_e, audioBuffer: Buffer, metadata: { duration: number; provider: string; sessionId?: number }) => {
    // Context-aware tone (v1.5 Work Item B): captured HERE, at recording
    // time, and persisted onto the entry (recordingStore.ts's
    // RecordingEntry.recordedProcessName) — so a later
    // on-demand "Clean up" click (handleRecordingsCleanup, transcribe.ts) can
    // resolve the SAME tone profile without re-reading the (by then possibly
    // very different) foreground app. Gated on contextAwareTone: the
    // active-win call only happens when the feature is on.
    // The window title is never stored: it can hold the subject of a mail.
    const context = loadSettings().contextAwareTone ? await getActiveContext() : null
    const { duration, provider, sessionId } = metadata
    const entry = await saveRecording(audioBuffer, {
      duration,
      provider,
      id: draftId(sessionId),
      audioWentTo: saidLive(sessionId)?.places ?? [],
      recordedProcessName: context?.processName
    }).catch((err) => {
      releaseDraft(sessionId)
      throw err
    })
    if (sessionId !== undefined) dropDraft(sessionId)
    return entry
  }))
  ipcMain.handle('recordings:update', guard((_e, id: string, updates: unknown) =>
    // Allowlist: only status/transcription/error are renderer-editable. filepath,
    // filename, id, size, timestamps, segments etc. are dropped (finding #10).
    updateRecording(String(id), sanitizeRecordingUpdate(updates)).finally(() => sendToAllWindows('recordings:changed'))
  ))
  ipcMain.handle('recordings:editText', guard((_e, id: unknown, text: unknown, base: unknown, turn?: unknown) => {
    if (typeof text !== 'string' || text.length > MAX_TRANSCRIPTION) return null
    return editText(String(id), text, String(base), turn === undefined ? undefined : Number(turn)).finally(() => sendToAllWindows('recordings:changed'))
  }))
  ipcMain.handle('recordings:delete', guard((_e, id: string) => {
    cancelReprocess(id)
    return deleteRecording(id)
  }))
  ipcMain.handle('recordings:roomMadeFrom', guard(() => roomMadeFrom()))
  ipcMain.handle('recordings:audioStillThere', guard(() => audioStillThere()))
  ipcMain.handle('recordings:deleteAudio', guard((_e, id: string) => deleteAudio(id).finally(() => sendToAllWindows('recordings:changed'))))
  ipcMain.handle('recordings:deleteAll', guard(async (_e, notepadToo?: unknown) => {
    // First: if it fails, nothing is deleted, and that is what the window says.
    if (notepadToo === true) eraseNotepad()
    cancelAllReprocess()
    const report = await deleteAllRecordings(rekeyOpenDrafts)
    return withDraftsLeft(report, deleteLeftoverDrafts())
  }))
  ipcMain.handle('recordings:deleteByDate', guard((_e, date: string, pageToo?: unknown) => {
    if (pageToo === true) deletePage(date)
    return deleteRecordingsByDate(date, cancelReprocess)
  }))
  ipcMain.handle('recordings:getAudio', guard((_e, id: string) => {
    try {
      return getRecordingAudio(id)
    } catch (err) {
      console.error('[Whisperio] recordings:getAudio failed:', err instanceof Error ? err.message : err)
      return null
    }
  }))
  ipcMain.handle('recordings:reprocess', guard((_e, id: string, wav?: unknown, only?: unknown) =>
    // The list that asked may be closed by now, and another one open.
    reprocessRecording(id, wav, only).finally(() => sendToAllWindows('recordings:changed'))
  ))
  const filesOf = new WeakMap<Electron.WebContents, Set<string>>()
  ipcMain.handle('recordings:addFile', guard(async ({ sender }, bytes: unknown, seconds: unknown) => {
    try {
      const entry = await addSoundFile(bytes, seconds)
      let files = filesOf.get(sender)
      if (!files) {
        files = new Set()
        filesOf.set(sender, files)
        const gone = (): void => {
          for (const id of files!) leftWaiting(id).then((changed) => { if (changed) sendToAllWindows('recordings:changed') }, () => {})
          files!.clear()
        }
        sender.once('destroyed', gone)
        sender.on('render-process-gone', gone)
      }
      files.add(entry.id)
      if (sender.isDestroyed()) await leftWaiting(entry.id)
      return entry
    } finally {
      sendToAllWindows('recordings:changed')
    }
  }))
  ipcMain.handle('recordings:transcribeUnsaved', guard(({ sender }, bytes: unknown, seconds: unknown, wav: unknown) => {
    // A text that only the closed window would have shown is not worth sending the sound for.
    const gone = (): void => { if (!loadSettings().keepText) cancelReprocess(UNSAVED_FILE) }
    sender.once('destroyed', gone)
    sender.once('render-process-gone', gone)
    return transcribeUnsavedFile(bytes, seconds, wav).finally(() => {
      sender.off('destroyed', gone)
      sender.off('render-process-gone', gone)
      sendToAllWindows('recordings:changed')
    })
  }))
  ipcMain.handle('recordings:cancelReprocess', guard((_e, id: unknown) => cancelReprocess(id)))
  ipcMain.handle('recordings:categories', guard(() => customCategories()))
  ipcMain.handle('recordings:addCategory', guard((_e, label: unknown) => addCategory(label)))
  ipcMain.handle('recordings:removeCategory', guard((_e, id: unknown) => removeCategory(id).finally(() => sendToAllWindows('recordings:changed'))))
  ipcMain.handle('recordings:digests', guard(() => getDigests()))
  ipcMain.handle('recordings:summarizeDay', guard(async (_e, day: unknown, agreed?: unknown) => {
    const result = await summarizeDay(day, agreed)
    if (result.status === 'done') sendToAllWindows('recordings:changed')
    return result
  }))
  ipcMain.handle('recordings:sortDay', guard(async (_e, day: unknown, agreed?: unknown) => {
    const result = await sortDay(day, agreed)
    if (result.status === 'done') sendToAllWindows('recordings:changed')
    return result
  }))
  ipcMain.handle('recordings:deleteDigest', guard((_e, day: string) => deleteDigest(day)))
  ipcMain.handle('notepad:days', guard(() => pageDays()))
  ipcMain.handle('notepad:startNew', guard(() => startNewNotepad()))
  ipcMain.handle('notepad:read', guard((_e, day: unknown) => readPage(day)))
  ipcMain.handle('notepad:write', guard((_e, day: unknown, text: unknown, base: unknown) => writePage(day, text, base)))
  ipcMain.handle('recordings:engines', guard((_e, id: string) => enginesToPickFrom(getEffectiveSettings(), getRecording(id)?.provider === 'conversation')))
  ipcMain.handle('recordings:cancelCleanup', guard((_e, id: unknown) => cancelRecordingsCleanup(id)))
  ipcMain.handle('recordings:cleanup', guard((_e, id: string, options: OnDemandCleanupRequest) =>
    handleRecordingsCleanup(id, options)
  ))

  ipcMain.handle('recordings:saveToFile', guard((event, scope: unknown) => saveNotes(scope, BrowserWindow.fromWebContents(event.sender))))

  // Full-text search across every saved transcript (searchService.ts). The
  // payload is a QUERY STRING and nothing else — no path, no id, no record
  // shape the renderer could steer storage with. A non-string or empty query
  // resolves to [] rather than throwing: this channel is invoked from a
  // debounced input, so a transport-level rejection mid-typing would surface
  // as a spurious error state, and "no query" genuinely means "no results".
  ipcMain.handle('recordings:search', guard((_e, query: unknown) =>
    typeof query === 'string' ? searchTranscripts(query) : []
  ))

  // Group-conversation mode (multi-speaker recording) IPC. `available`
  // mirrors the mobile app's Conversation record button guard — the button
  // is disabled with a hint when no diarizing provider (ElevenLabs/
  // Deepgram/AssemblyAI) is configured, checked BEFORE the renderer even
  // starts capturing audio.
  ipcMain.handle('conversation:available', guard(() => {
    try {
      return getConfiguredDiarizingProvider(getEffectiveSettings()) !== null
    } catch {
      return true // Unknown settings: the recording is kept, and it says why nothing was sent.
    }
  }))
  ipcMain.handle('conversation:start', guard(() => startConversation()))
  ipcMain.handle('conversation:pause', guard((_e, on: unknown) => pauseConversation(on === true)))
  ipcMain.handle('conversation:state', guard(() => getConversationState()))
  setConversationListener((st) => sendToAllWindows('conversation:state', st))
  ipcMain.handle('conversation:save', guard(async (_e, audioBuffer: Buffer, metadata: { duration: number; sessionId?: number }) => {
    const { duration, sessionId } = metadata
    let entry: Awaited<ReturnType<typeof saveRecording>>
    try {
      entry = await saveRecording(audioBuffer, { duration, provider: 'conversation', id: draftId(sessionId), audioWentTo: [] })
    } catch (err) {
      console.error('[Whisperio] Conversation not saved:', (err as NodeJS.ErrnoException).code ?? (err as Error).name)
      return { saved: false, partKept: releaseDraft(sessionId) }
    }
    if (sessionId !== undefined) dropDraft(sessionId)
    sendToAllWindows('recordings:changed')
    // Not awaited: the audio is safe, and a slow provider must not hold up the next dictation.
    void transcribeStoredConversation(entry.id).finally(() => sendToAllWindows('recordings:changed'))
    return { saved: true, partKept: false }
  }))
  ipcMain.handle('dictation:draft', guard((_e, sessionId: number, piece: Buffer) => appendDraft(sessionId, Buffer.from(piece))))
  ipcMain.handle('recordings:renameSpeaker', guard(async (_e, id: string, speakerId: string, name: string) => {
    const entry = getRecording(id)
    if (!entry) return null
    const speakerNames = { ...(entry.speakerNames || {}), [speakerId]: name }
    const updated = await updateRecording(id, { speakerNames })
    if (updated?.segments) {
      // Keep the labeled plain-text rendering (search/copy/cleanup) in sync
      // with the rename — recomputed from the untouched segments, never a
      // string-replace on the old text.
      await updateRecording(id, { transcription: transcriptText(updated.segments, speakerNames) })
    }
    return getRecording(id)
  }))

  // Model manager IPC handlers
  ipcMain.handle('models:available', guard(() => getAvailableModels()))
  ipcMain.handle('models:local', guard(() => [...getLocalModels(), ...getCustomModels()]))
  ipcMain.handle('models:download', guard(async (_e, modelId: string) => {
    setDownloadProgressCallback((progress) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('models:download-progress', progress)
        }
      })
    })
    return downloadModel(modelId)
  }))
  ipcMain.handle('models:downloadCustom', guard(async (_e, url: string, filename: string) => {
    setDownloadProgressCallback((progress) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('models:download-progress', progress)
        }
      })
    })
    return downloadCustomModel(url, filename)
  }))
  ipcMain.handle('models:cancelDownload', guard((_e, modelId: string) => cancelDownload(modelId)))
  ipcMain.handle('models:delete', guard((_e, modelId: string) => deleteModel(modelId)))

  // Local server IPC handlers
  // EXPERIMENTAL Parakeet (flag: experimentalParakeet)
  const parakeetEnabled = (): boolean => parakeetAllowed(loadSettings())
  ipcMain.handle('parakeet:status', guard(() => ({
    ...getParakeetModelStatus(),
    runtimeInstalled: isParakeetRuntimeInstalled()
  })))
  ipcMain.handle('parakeet:download', guard(async () => {
    if (!parakeetEnabled()) throw new Error('Parakeet is experimental and disabled.')
    setDownloadProgressCallback((progress) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) win.webContents.send('models:download-progress', progress)
      })
    })
    await downloadParakeetModel()
    return { ...getParakeetModelStatus(), runtimeInstalled: isParakeetRuntimeInstalled() }
  }))
  // Not gated by the flag: it only stops work (a running download + the worker), never starts any.
  ipcMain.handle('parakeet:cancel', guard(async () => {
    cancelParakeetDownload(cancelDownload)
    await shutdownParakeet()
    return true
  }))
  ipcMain.handle('parakeet:delete', guard(async () => {
    if (!parakeetEnabled()) throw new Error('Parakeet is experimental and disabled.')
    await shutdownParakeet()
    deleteParakeetModel()
    return { ...getParakeetModelStatus(), runtimeInstalled: isParakeetRuntimeInstalled() }
  }))

  ipcMain.handle('server:check', guard((_e, address: unknown, key: unknown, keyServer: unknown, model: unknown, quick: unknown) =>
    // A stored key belongs to the server that is stored with it, whatever the window says.
    checkOwnServer(address, keyFromWindow(key, 'sttApiKey', storedSettings), isSavedKey(key) ? storedSettings().sttApiKeyServer : keyServer, model, quick === 'alive' || quick === 'silent' ? quick : undefined)
  ))
  ipcMain.handle('server:status', guard(() => getServerStatus()))
  ipcMain.handle('server:start', guard(async (_e, modelFilename: string) => {
    setServerStatusCallback((status) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('server:status-changed', status)
        }
      })
    })
    await startServer(modelFilename)
    return getServerStatus()
  }))
  ipcMain.handle('server:stop', guard(() => {
    stopServer()
    return getServerStatus()
  }))

  // Auto-update IPC handlers
  ipcMain.handle('updater:getStatus', guard(() => getUpdateState()))
  ipcMain.handle('updater:check', guard(() => {
    checkForUpdatesManual()
    return getUpdateState()
  }))
  ipcMain.handle('updater:install', guard(() => installUpdate()))
  // Fixed URL, never renderer-supplied: opens the GitHub Releases page in the default browser.
  ipcMain.handle('updater:openReleases', guard(() => shell.openExternal(RELEASES_URL)))

  // Window control IPC handlers (for custom title bar)
  ipcMain.on('window:minimize', guardOn((event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  }))
  ipcMain.on('window:maximize', guardOn((event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win?.isMaximized()) win.unmaximize()
    else win?.maximize()
  }))
  ipcMain.on('window:close', guardOn((event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  }))

  // Expose the real app version to the renderer (settings badge)
  ipcMain.handle('app:getVersion', guard(() => app.getVersion()))

  // Initialize Whisperio dictation (overlay + hotkey)
  setMicSignListener((on) => setTrayRecording(on ? stopRecording : null))
  initDictation(announceRecovered)

  // Create system tray icon (replaces anchor window)
  createTray()

  // A tray icon alone does not tell a new user what to do next.
  if (firstRun) openSettingsWindow()

  // Auto-update from GitHub releases
  const atStart = loadSettings()
  initAutoUpdater(!atStart.settingsUnknown && atStart.checkForUpdates !== false)

  // Another program held the settings at the start: what was set up without them is done again once they are free.
  if (wereSettingsUnreadable()) {
    const timer = setInterval(() => {
      if (!canReadSettingsNow()) return
      const settings = loadSettings()
      if (settings.settingsUnknown === 'unreadable') return
      clearInterval(timer)
      refreshUrlSettings()
      syncProtocolRegistration()
      reRegisterHotkeys()
      rebuildMenu()
      setUpdateChecksEnabled(!settings.settingsUnknown && settings.checkForUpdates !== false)
    }, 2000)
  }

  console.log('[Whisperio] Ready — press hotkey to dictate')
}).catch((err) => {
  handleStartupFailure(err, dialog, app)
})

// macOS: the app runs as a menubar/tray app with no persistent main window.
// Clicking the Dock/Launchpad icon fires 'activate' — open Settings so the
// user has a way to reach the UI (the tray menu is the only other entry point).
app.on('activate', () => {
  openSettingsWindow()
})

// Keep app alive when all windows close (tray holds it)
app.on('window-all-closed', () => {
  // Do nothing — tray keeps the app running
})

app.on('before-quit', () => {
  void shutdownParakeet()
  // Don't leave the managed whisper-server holding RAM and port 8178.
  stopServer()
  cleanupDictation()
  destroyTray()
})
