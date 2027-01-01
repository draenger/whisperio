import { app, net } from 'electron'
import { existsSync, mkdirSync, unlinkSync, createWriteStream } from 'fs'
import { join, resolve, sep, basename } from 'path'
import { execFile, type ChildProcess } from 'child_process'
import { createConnection } from 'net'
import { newHasher, checkDigest, hashFile, getStoredHash, storeHash, forgetHash, IntegrityError } from './downloadIntegrity'

const WHISPER_CPP_RELEASE = 'v1.8.4'
const WHISPER_BIN_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_CPP_RELEASE}/whisper-bin-x64.zip`
const SERVER_PORT = 8178

// SHA-256 of whisper-bin-x64.zip for WHISPER_CPP_RELEASE, pinned 2026-11-03 from
// the GitHub release asset digest and re-checked with sha256sum on a fresh
// download. A download that does not match is discarded. The hashes of the
// extracted files are still recorded on install and re-checked on every launch.
// Bump this together with WHISPER_CPP_RELEASE.
const WHISPER_BIN_SHA256: string | null = '74f973345cb52ef5ba3ec9e7e7af8e48cc8c71722d1528603b80588a11f82e3e'
const ZIP_INTEGRITY_KEY = `whisper-bin-x64.zip@${WHISPER_CPP_RELEASE}`
const INSTALLED_FILES = ['whisper-server.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll']
const SERVER_HINT = 'Reinstall the local server from Settings.'

/** Forget the server's TOFU records (zip + installed files); done on every (re)install. */
export function resetServerIntegrity(): void {
  forgetHash(ZIP_INTEGRITY_KEY)
  for (const n of INSTALLED_FILES) forgetHash(installedKey(n))
}
const installedKey = (name: string): string => `whisper-server-installed:${WHISPER_CPP_RELEASE}:${name}`

/**
 * Refuse to execute a whisper-server whose files no longer match the hashes
 * recorded at install. A legacy install with no record is recorded now (TOFU).
 */
export function verifyInstalledServer(): void {
  const dir = getServerDir()
  for (const name of INSTALLED_FILES) {
    const p = join(dir, name)
    if (!existsSync(p)) continue
    const actual = hashFile(p)
    const recorded = getStoredHash(installedKey(name))
    if (!recorded) {
      console.warn(`[integrity] No recorded SHA-256 for installed ${name}; recording now (TOFU): ${actual}`)
      storeHash(installedKey(name), actual)
    } else if (recorded !== actual) {
      throw new IntegrityError(
        `whisper-server integrity check failed: ${name} was modified after install ` +
          `(recorded ${recorded}, found ${actual}). Refusing to start. ` +
          `${SERVER_HINT} (Or delete the whisper-server folder in the app data directory.)`
      )
    }
  }
}

// Idle reclaim: the whisper-server holds its loaded model resident in RAM/VRAM
// for the whole app lifetime. Without an idle sweep a user who transcribes once
// and then leaves the app open pays that memory cost indefinitely. Stamp
// `lastUsedAt` on start + on each transcription request (markServerUsed) and
// auto-stop the server once it has been idle past the TTL. It lazily re-spawns
// on the next startServer() call.
const DEFAULT_IDLE_TTL_MS = 15 * 60 * 1000
const IDLE_SWEEP_INTERVAL_MS = 60 * 1000

// Readiness detection. whisper.cpp's server prints exactly one line once the
// HTTP listener is actually bound and able to serve /inference:
//   "whisper server listening at http://127.0.0.1:8178"
// Match that line and nothing else. The previous check accepted the bare
// substrings 'running' and 'ready' anywhere in the output, which any startup
// log line ("ggml backend ... running", a model path containing "ready", a
// warning about an already-ready cache) could satisfy — flipping the status to
// 'running' and resolving startServer() before the port accepted connections.
const READY_LINE_RE = /whisper\s+server\s+listening\s+at\s+https?:\/\/\S+/i
// stdout/stderr arrive in arbitrary chunks, so the ready line can be split
// across two 'data' events. Keep a bounded rolling tail so a match can still
// be found across the seam without the buffer growing with the server's log.
const READY_TAIL_MAX = 4096

let serverProcess: ChildProcess | null = null
let serverStatus: 'stopped' | 'starting' | 'running' | 'error' = 'stopped'
let serverModel: string | null = null
let statusCallback: ((status: ServerStatus) => void) | null = null
let idleTtlMs = DEFAULT_IDLE_TTL_MS
let lastUsedAt = 0
let idleSweepTimer: ReturnType<typeof setInterval> | null = null

/** Override the idle TTL (ms) after which an idle server is auto-stopped. */
export function setIdleTtlMs(ms: number): void {
  idleTtlMs = ms
}

/**
 * Record that the local server was just used (a transcription request hit it).
 * Resets the idle clock so an actively-used server is not reclaimed.
 */
export function markServerUsed(): void {
  lastUsedAt = Date.now()
}

function clearIdleSweep(): void {
  if (idleSweepTimer) {
    clearInterval(idleSweepTimer)
    idleSweepTimer = null
  }
}

/**
 * Repair module state after a start attempt blew up.
 *
 * `startServer()` flips `serverStatus` to 'starting' before the slow parts
 * (binary download, model lookup, spawning the process). Any throw after that
 * point used to leave the status wedged at 'starting' forever, and since the
 * start guard rejects on 'starting', every later retry failed with a
 * misleading 'Server is already running.' Reset to 'error' -- a status the
 * guard accepts -- so a retry can actually run.
 *
 * Guarded on 'starting': the process 'error'/'exit' handlers already settle
 * the status themselves, so this must not emit a second, duplicate update for
 * failures they have already handled.
 */
function failStart(error: unknown): void {
  if (serverStatus !== 'starting') return
  clearIdleSweep()
  serverProcess = null
  serverStatus = 'error'
  emitStatus(error instanceof Error ? error.message : String(error))
}

function startIdleSweep(): void {
  clearIdleSweep()
  lastUsedAt = Date.now()
  idleSweepTimer = setInterval(() => {
    if (serverStatus === 'running' && Date.now() - lastUsedAt >= idleTtlMs) {
      stopServer()
    }
  }, IDLE_SWEEP_INTERVAL_MS)
  // Don't let the sweep timer keep the event loop (or the Electron app) alive.
  idleSweepTimer.unref?.()
}

export interface ServerStatus {
  status: 'stopped' | 'starting' | 'running' | 'error'
  model: string | null
  port: number
  error?: string
  platform: string
}

function getServerDir(): string {
  const dir = join(app.getPath('userData'), 'whisper-server')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function getServerExePath(): string {
  return join(getServerDir(), 'whisper-server.exe')
}

function getModelsDir(): string {
  return join(app.getPath('userData'), 'models')
}

function emitStatus(error?: string): void {
  statusCallback?.({
    status: serverStatus,
    model: serverModel,
    port: SERVER_PORT,
    error,
    platform: process.platform
  })
}

export function setServerStatusCallback(cb: (status: ServerStatus) => void): void {
  statusCallback = cb
}

export function getServerStatus(): ServerStatus {
  return {
    status: serverStatus,
    model: serverModel,
    port: SERVER_PORT,
    platform: process.platform
  }
}

export function isServerBinaryAvailable(): boolean {
  return process.platform === 'win32' && existsSync(getServerExePath())
}

export async function downloadServerBinary(): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Auto-download is only available on Windows. Install whisper-server manually.')
  }

  const serverDir = getServerDir()
  const zipPath = join(serverDir, 'whisper-bin-x64.zip')

  // Download zip
  const zipDigest = await downloadFile(WHISPER_BIN_URL, zipPath)
  let commitZip: () => void
  try {
    commitZip = checkDigest(ZIP_INTEGRITY_KEY, `whisper-bin-x64.zip ${WHISPER_CPP_RELEASE}`, zipDigest, WHISPER_BIN_SHA256, SERVER_HINT).commit
  } catch (err) {
    try { unlinkSync(zipPath) } catch { /* ignore */ }
    throw err
  }

  // Extract all files from Release/ folder (server + required DLLs)
  const exePath = getServerExePath()
  await new Promise<void>((resolve, reject) => {
    execFile('powershell', [
      '-NoProfile', '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
      `$zip = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); ` +
      `$needed = @('whisper-server.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll'); ` +
      `foreach ($entry in $zip.Entries) { ` +
      `  if ($needed -contains $entry.Name) { ` +
      `    $dest = Join-Path '${serverDir.replace(/'/g, "''")}' $entry.Name; ` +
      `    $stream = $entry.Open(); ` +
      `    $file = [System.IO.File]::Create($dest); ` +
      `    $stream.CopyTo($file); ` +
      `    $file.Close(); $stream.Close(); ` +
      `  } ` +
      `}; ` +
      `$zip.Dispose()`
    ], (err) => {
      try { unlinkSync(zipPath) } catch { /* ignore */ }
      if (err) reject(new Error(`Failed to extract: ${err.message}`))
      else resolve()
    })
  })

  // The extraction loop above is best-effort per zip entry: it copies whatever
  // matches $needed and exits 0 even when it matched nothing. If the release
  // archive's layout changes (renamed entry, nested folder), powershell would
  // "succeed" having written no exe, and the failure would only surface later
  // as an opaque spawn ENOENT from startServer. Verify at the point the file
  // is supposed to exist and fail loudly with an actionable message.
  if (!existsSync(exePath)) {
    throw new Error(
      `Extraction reported success but whisper-server.exe is missing at ${exePath}. ` +
        `The whisper.cpp ${WHISPER_CPP_RELEASE} archive layout may have changed — ` +
        'install whisper-server manually.'
    )
  }

  commitZip()
  for (const name of INSTALLED_FILES) {
    const p = join(serverDir, name)
    if (existsSync(p)) storeHash(installedKey(name), hashFile(p))
  }

  return exePath
}

/**
 * Resolve a model filename to a path confined to the models dir. Rejects
 * anything that is not a bare `*.bin` filename (path separators, `..`,
 * absolute paths, drive prefixes) so a compromised renderer cannot make the
 * server load an arbitrary file.
 */
export function resolveModelPath(modelFilename: unknown): string {
  if (
    typeof modelFilename !== 'string' ||
    !modelFilename.toLowerCase().endsWith('.bin') ||
    modelFilename.includes(String.fromCharCode(0)) ||
    basename(modelFilename) !== modelFilename ||
    modelFilename.includes('/') ||
    modelFilename.includes(String.fromCharCode(92)) ||
    modelFilename.includes('..')
  ) {
    throw new Error('Invalid model filename.')
  }
  const modelsDir = resolve(getModelsDir())
  const full = resolve(modelsDir, modelFilename)
  if (!full.startsWith(modelsDir + sep)) {
    throw new Error('Invalid model filename.')
  }
  return full
}

export async function startServer(modelFilename: string): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('Auto-start is only available on Windows.')
  }

  if (serverStatus === 'running' || serverStatus === 'starting') {
    throw new Error('Server is already running.')
  }

  // Everything below can flip serverStatus to 'starting'; failStart() makes
  // sure no failure path leaves it there, so retries are never blocked by a
  // bogus 'Server is already running.'
  try {
    const exePath = getServerExePath()
    if (!existsSync(exePath)) {
      serverStatus = 'starting'
      emitStatus()
      resetServerIntegrity()
      await downloadServerBinary()
    }
    verifyInstalledServer()

    const modelPath = resolveModelPath(modelFilename)
    if (!existsSync(modelPath)) {
      throw new Error(`Model not found: ${modelFilename}`)
    }

    serverStatus = 'starting'
    serverModel = modelFilename
    emitStatus()

    await new Promise<void>((resolve, reject) => {
      const proc = execFile(exePath, [
        '-m', modelPath,
        '--port', String(SERVER_PORT),
        '--host', '127.0.0.1'
      ])

      serverProcess = proc
      let started = false
      let outputTail = ''
      let assumeRunningTimer: NodeJS.Timeout | null = null
      const clearAssumeRunningTimer = (): void => {
        if (assumeRunningTimer) {
          clearTimeout(assumeRunningTimer)
          assumeRunningTimer = null
        }
      }

      const checkOutput = (data: string): void => {
        console.log(`[whisper-server] ${data}`)
        if (started) return
        outputTail = (outputTail + data).slice(-READY_TAIL_MAX)
        if (!READY_LINE_RE.test(outputTail)) return
        started = true
        outputTail = ''
        clearAssumeRunningTimer()
        serverStatus = 'running'
        startIdleSweep()
        emitStatus()
        resolve()
      }

      proc.stdout?.on('data', checkOutput)
      proc.stderr?.on('data', checkOutput)

      proc.on('error', (err) => {
        clearAssumeRunningTimer()
        clearIdleSweep()
        serverStatus = 'error'
        serverProcess = null
        emitStatus(err.message)
        if (!started) reject(err)
      })

      proc.on('exit', (code) => {
        clearAssumeRunningTimer()
        clearIdleSweep()
        serverProcess = null
        if (serverStatus === 'running') {
          serverStatus = 'stopped'
          emitStatus()
        } else if (serverStatus === 'stopped') {
          // stopServer() already settled the status deliberately: the user hit
          // Stop while the server was still starting, and that kill is what
          // produced this exit. Falling through to the branch below overwrote
          // the honest 'stopped' with 'error' and pushed a bogus
          // `Server exited with code null` to the UI for something the user
          // asked for. Leave the status alone -- but still settle the pending
          // startServer() promise so its caller cannot hang forever.
          if (!started) reject(new Error('Server was stopped before it finished starting.'))
        } else if (!started) {
          serverStatus = 'error'
          emitStatus(`Server exited with code ${code}`)
          reject(new Error(`Server exited with code ${code}`))
        }
      })

      // If the server doesn't print its ready line in 30s, consider it running
      // anyway -- a build that logs differently must not hang startup forever.
      // The handle is cleared on success/error/exit so the timer doesn't leak;
      // a timer firing with no live process settles as failure instead of
      // pinning serverStatus at 'starting' forever.
      assumeRunningTimer = setTimeout(() => {
        assumeRunningTimer = null
        if (started) return
        if (serverProcess && !serverProcess.killed) {
          started = true
          serverStatus = 'running'
          startIdleSweep()
          emitStatus()
          resolve()
          return
        }
        reject(new Error('Server failed to start: the process is no longer running.'))
      }, 30_000)
    })
  } catch (err) {
    failStart(err)
    throw err
  }
}

// Must stay well below the hotkeyManager 60 s safety timer.
export const ENSURE_TIMEOUT_MS = 20_000
let ensurePromise: Promise<void> | null = null

function isManagedUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl)
    return (
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
      u.port === String(SERVER_PORT)
    )
  } catch {
    return false
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(msg)), ms)
    p.then(
      (v) => { clearTimeout(t); res(v) },
      (e) => { clearTimeout(t); rej(e) }
    )
  })
}

/** True when something already accepts TCP connections on the server port. */
function portAnswers(): Promise<boolean> {
  return new Promise((res) => {
    const sock = createConnection({ host: '127.0.0.1', port: SERVER_PORT })
    const done = (v: boolean): void => { sock.destroy(); res(v) }
    sock.setTimeout(500, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

async function waitUntilRunning(): Promise<void> {
  while (serverStatus === 'starting') {
    await new Promise((r) => setTimeout(r, 100))
  }
  if (serverStatus !== 'running') throw new Error('Local whisper server failed to start.')
}

/**
 * Make sure the managed local whisper-server is up, (re)starting it on demand
 * (e.g. after the idle sweep stopped it). Concurrent callers share one start.
 * Resolves once the server is ready; rejects on failure or after a bounded
 * timeout. Stamps the idle clock.
 */
export function ensureLocalServer(modelFilename: string): Promise<void> {
  if (serverStatus === 'running') {
    markServerUsed()
    return Promise.resolve()
  }
  if (ensurePromise) return ensurePromise
  const run = (async (): Promise<void> => {
    if (serverStatus === 'starting') await waitUntilRunning()
    else if (await portAnswers()) {
      // Someone else (e.g. the user's own whisper-server) already serves the
      // port: use it, don't spawn a second one that cannot bind.
      return
    } else await startServer(modelFilename)
    markServerUsed()
  })()
  const guarded = withTimeout(run, ENSURE_TIMEOUT_MS, 'Timed out starting the local whisper server.')
  ensurePromise = guarded
  const clear = (): void => { if (ensurePromise === guarded) ensurePromise = null }
  guarded.then(clear, clear)
  return guarded
}

/** The app's own server at this address runs, or will be started by the next dictation. */
export function managedServerCanStart(baseUrl: string, whisperModel: string): boolean {
  if (!isManagedUrl(baseUrl) || !isServerBinaryAvailable()) return false
  const name = whisperModel.trim()
  if (!name) return false
  try {
    return existsSync(resolveModelPath(name.toLowerCase().endsWith('.bin') ? name : `${name}.bin`))
  } catch {
    return false
  }
}

/**
 * Called right before a selfhosted transcription. If the configured base URL
 * points at the managed server (127.0.0.1:8178), the platform/binary/model are
 * available, make sure it is running. No-op otherwise (manual servers).
 */
export async function ensureManagedServerForUrl(baseUrl: string, whisperModel: string): Promise<void> {
  if (!isManagedUrl(baseUrl)) return
  if (!isServerBinaryAvailable()) return
  const name = (whisperModel || '').trim()
  if (!name) return
  const filename = name.toLowerCase().endsWith('.bin') ? name : `${name}.bin`
  let modelPath: string
  try { modelPath = resolveModelPath(filename) } catch { return }
  if (serverStatus !== 'running' && !existsSync(modelPath)) return
  await ensureLocalServer(filename)
}

export function stopServer(): void {
  clearIdleSweep()
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill()
    serverProcess = null
  }
  serverStatus = 'stopped'
  serverModel = null
  emitStatus()
}

function downloadFile(url: string, destPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hasher = newHasher()
    // redirect: 'follow' — the GitHub release URL always redirects to a CDN
    // host, and Electron's net stack chases those internally. The 'response'
    // event therefore only ever fires for the final hop, so a 3xx here is a
    // genuine failure (e.g. redirect chain exhausted), not something to follow
    // by hand.
    const request = net.request({ url, redirect: 'follow' })

    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`Download failed: HTTP ${response.statusCode}`))
        return
      }

      // Electron's IncomingMessage is a Node Readable at runtime but its
      // typings don't surface pause/resume; cast for backpressure control.
      const readable = response as unknown as NodeJS.ReadableStream
      const writeStream = createWriteStream(destPath)
      let failed = false
      const fail = (err: unknown): void => {
        if (failed) return
        failed = true
        writeStream.destroy()
        try { unlinkSync(destPath) } catch { /* ignore */ }
        reject(err instanceof Error ? err : new Error(String(err)))
      }
      // Without an 'error' listener a disk-full / unwritable destination would
      // crash the Electron main process via an unhandled stream error.
      writeStream.on('error', fail)
      response.on('data', (chunk: Buffer) => {
        if (failed) return
        hasher.update(chunk)
        if (!writeStream.write(chunk)) {
          readable.pause()
          writeStream.once('drain', () => { if (!failed) readable.resume() })
        }
      })
      // Resolve only after bytes are flushed to disk, so a partial/corrupt zip
      // isn't reported as a successful download.
      response.on('end', () => {
        if (failed) return
        writeStream.end(() => { if (!failed) resolve(hasher.digest('hex')) })
      })
      response.on('error', fail)
    })

    request.on('error', reject)
    request.end()
  })
}
