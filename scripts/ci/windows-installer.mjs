// Trials of the installer that was just built, for a throwaway Windows machine in CI:
//   node scripts/ci/windows-installer.mjs install   installs it, starts it twice on an empty profile, uninstalls it
//   node scripts/ci/windows-installer.mjs update    latest public version, then this one, then the public one again,
//                                                   with the same settings, history and keys
// It installs programs and writes to the real profile folder, so it refuses to run anywhere else.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { answers, closeApp, evaluate, findWindow, screenshot } from './devtools.mjs'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  console.error('Only for a Windows machine of GitHub: it changes the installed Whisperio and its profile.')
  process.exit(2)
}

const PORT = 9333
const DOWNLOADS = 'https://github.com/draenger/whisperio/releases/latest/download'
const desktop = resolve(import.meta.dirname, '../../desktop')
const version = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version
const built = join(desktop, 'dist', `Whisperio-Setup-${version}.exe`)
const profile = join(process.env.APPDATA, 'whisperio')
const report = join(desktop, 'trial')
mkdirSync(report, { recursive: true })

const lines = []
let failed = 0
function say(line) {
  console.log(line)
  lines.push(line)
}
function check(what, ok, more = '') {
  if (!ok) failed++
  say(`- ${ok ? 'PASS' : 'FAIL'} ${what}${!ok && more ? `: ${more}` : ''}`)
}
async function until(what, seconds, test) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const value = await test()
    if (value) return value
    if (Date.now() > end) throw new Error(`${what}: not in ${seconds} s`)
    await sleep(500)
  }
}

// ---------- the program ----------
const running = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq Whisperio.exe', '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).includes('Whisperio.exe')

function installed() {
  const programs = join(process.env.LOCALAPPDATA, 'Programs')
  if (!existsSync(programs)) return null
  const folder = readdirSync(programs).map((name) => join(programs, name)).find((dir) => existsSync(join(dir, 'Whisperio.exe')))
  return folder ?? null
}

async function install(setup, name) {
  const code = await new Promise((done, fail) => {
    const installer = spawn(setup, ['/S', '/currentuser'], { stdio: 'ignore', timeout: 300_000 })
    installer.on('error', fail)
    installer.on('exit', done)
  })
  check(`${name} installs silently`, code === 0 && installed() !== null, `exit code ${code}, folder ${installed() ? 'found' : 'missing'}`)
  if (!installed()) throw new Error('Nothing to start')
}

let output = ''
async function start(name) {
  output = ''
  const exe = join(installed(), 'Whisperio.exe')
  const app = spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] })
  const keep = (chunk) => { output = (output + chunk).slice(-4000) }
  app.stdout.on('data', keep)
  app.stderr.on('data', keep)
  app.on('error', (err) => keep(err.message))
  await until(`${name} starts`, 60, () => answers(PORT))
  await sleep(3000)
  check(`${name}: it starts and stays`, app.exitCode === null && running())
}

/** The settings window. The first start opens it by itself; later a second start of the program does. */
async function settings() {
  let window = await findWindow(PORT, 'settings.html')
  if (!window) {
    const again = () => spawn(join(installed(), 'Whisperio.exe'), [], { stdio: 'ignore' })
    again()
    const late = setTimeout(again, 10_000) // the first one may have come before the program was ready
    window = await until('the settings window', 30, () => findWindow(PORT, 'settings.html')).finally(() => clearTimeout(late))
  }
  await until('the settings window is loaded', 30, () => evaluate(window, "typeof window.api !== 'undefined' && document.body.innerText.length > 50"))
  return window
}

async function quit(name) {
  await closeApp(PORT).catch(() => {})
  const gone = await until('', 20, () => !running()).catch(() => false)
  // No verdict: whether Electron takes this request at all depends on its version. "Quit" in the tray is tried by hand.
  say(`- NOTE ${name}: ${gone ? 'closes by itself when asked' : 'did not take the request to close and was ended'}`)
  if (!gone) {
    try { execFileSync('taskkill', ['/F', '/T', '/IM', 'Whisperio.exe'], { stdio: 'ignore' }) } catch { /* it was gone after all */ }
    await until('Whisperio is gone', 20, () => !running())
  }
}

async function picture(window, file) {
  await sleep(1500)
  writeFileSync(join(report, file), await screenshot(window))
}

// ---------- trial 1 ----------
async function trialInstall() {
  check('the profile is empty before', !existsSync(join(profile, 'settings.json')))
  await install(built, version)

  await start('the first start')
  const first = await until('the settings open by themselves at the first start', 30, () => findWindow(PORT, 'settings.html')).catch(() => null)
  check('the settings open by themselves at the first start', first !== null)
  const window = first ?? await settings()
  await until('the settings window is loaded', 30, () => evaluate(window, "typeof window.api !== 'undefined' && document.body.innerText.length > 50"))
  const shown = await evaluate(window, 'window.api.window.getVersion()')
  check(`it is version ${version}`, shown === version, String(shown))
  check('Windows can keep the keys', await evaluate(window, 'window.api.settings.keyStorageAvailable()'))
  await picture(window, 'first-start.png')
  window.close()
  await quit('the first start')

  await start('the second start')
  const again = await settings()
  check('it starts again on the same profile', (await evaluate(again, 'window.api.window.getVersion()')) === version)
  await picture(again, 'second-start.png')
  again.close()
  await quit('the second start')

  const folder = installed()
  const uninstaller = readdirSync(folder).find((name) => /^Uninstall .*\.exe$/.test(name))
  spawn(join(folder, uninstaller), ['/S', '/currentuser'], { stdio: 'ignore' })
  // It goes on as a copy of itself, so its exit says nothing.
  const gone = await until('', 60, () => !existsSync(join(folder, 'Whisperio.exe'))).catch(() => false)
  check('it uninstalls silently', gone)
  check('uninstalling leaves the profile alone', existsSync(join(profile, 'settings.json')))
}

// ---------- trial 2 ----------
// Made up, like everything in this profile.
const FAKE_OPENAI = 'sk-fake-not-a-real-key-000000000000-WXYZ'
const FAKE_SERVER_KEY = 'fake-server-key-not-real-1234567890'
const KEPT = { transcriptionLanguage: 'pl', dictationHotkey: 'Ctrl+Alt+F9' }
const HISTORY = 'A made-up sentence that has to survive: zażółć gęślą jaźń.'

/** One second of a tone: silence might not be sent at all. */
function tone() {
  const rate = 16_000
  const wav = Buffer.alloc(44 + rate * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + rate * 2, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(rate * 2, 40)
  for (let i = 0; i < rate; i++) wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  return wav
}

/** A speech server of its own: it hears which key really arrives with the sound. */
async function speechServer() {
  const heard = { key: '', bytes: 0, says: '' }
  const server = createServer((request, response) => {
    let bytes = 0
    request.on('data', (chunk) => { bytes += chunk.length })
    request.on('end', () => {
      if (bytes > 20_000) Object.assign(heard, { key: request.headers.authorization ?? '', bytes })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: heard.says }))
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { heard, address: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

function seedProfile() {
  const recordings = join(profile, 'recordings')
  mkdirSync(recordings, { recursive: true })
  // No check for updates: the old version must not replace itself in the middle.
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ checkForUpdates: false }))
  const wav = tone()
  const entry = (id, more) => {
    const filepath = join(recordings, `${id}.wav`)
    writeFileSync(filepath, wav)
    return { id, filename: `${id}.wav`, filepath, timestamp: Date.now() - 3_600_000, duration: 1, provider: 'selfhosted', size: wav.length, ...more }
  }
  writeFileSync(join(recordings, 'index.json'), JSON.stringify({
    recordings: [
      entry('kept', { status: 'completed', transcription: HISTORY }),
      entry('again', { status: 'failed', error: 'Made up' })
    ]
  }))
}

/** Files of the profile that hold a key anybody could read. */
function readableKeys(dir = profile) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name)
    if (item.isDirectory()) return readableKeys(path)
    if (statSync(path).size > 20_000_000) return []
    let text
    try { text = readFileSync(path, 'latin1') } catch { return [] } // held by Chromium
    return text.includes(FAKE_OPENAI) || text.includes(FAKE_SERVER_KEY) ? [item.name] : []
  })
}

async function publicVersion() {
  const get = async (name) => {
    const response = await fetch(`${DOWNLOADS}/${name}`, { signal: AbortSignal.timeout(300_000) })
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  }
  const yml = (await get('latest.yml')).toString('utf8')
  const old = /^version: (\d+\.\d+\.\d+)\s*$/m.exec(yml)?.[1]
  if (!old) throw new Error('latest.yml names no version')
  const name = `Whisperio-Setup-${old}.exe`
  const setup = await get(name)
  check(`the public installer of ${old} is the one that latest.yml names`, yml.includes(createHash('sha512').update(setup).digest('base64')))
  const path = join(process.env.RUNNER_TEMP, name)
  writeFileSync(path, setup)
  return { old, path }
}

async function inspect(name, expected, server, file) {
  await start(name)
  const window = await settings()
  const shown = await evaluate(window, 'window.api.window.getVersion()')
  check(`${name}: it is version ${expected}`, shown === expected, String(shown))

  const now = await evaluate(window, 'window.api.settings.load()')
  for (const [field, value] of Object.entries(KEPT)) check(`${name}: ${field} is kept`, now[field] === value, String(now[field]))
  check(`${name}: the providers are kept`, JSON.stringify(now.providerChain) === '["selfhosted"]', JSON.stringify(now.providerChain))
  check(`${name}: the server address is kept`, now.openaiBaseUrl === server.address)
  // A newer version gives the window only the end of a key.
  check(`${name}: the OpenAI key is kept`, now.openaiApiKey === FAKE_OPENAI || String(now.openaiApiKey).endsWith(`:${FAKE_OPENAI.slice(-4)}`))

  const list = await evaluate(window, 'window.api.recordings.list()')
  check(`${name}: both recordings are there`, list.length === 2, String(list.length))
  check(`${name}: the text of the old recording is kept`, list.find((r) => r.id === 'kept')?.transcription === HISTORY)

  Object.assign(server.heard, { key: '', bytes: 0, says: `Made-up answer for ${name}` })
  const again = await evaluate(window, "window.api.recordings.reprocess('again').catch((e) => ({ error: String(e) }))")
  check(`${name}: the sound of a recording can be sent again`, server.heard.bytes > 20_000, String(again?.error ?? ''))
  check(`${name}: the server gets the right key`, server.heard.key === `Bearer ${FAKE_SERVER_KEY}`)
  check(`${name}: its answer is saved`, again?.transcription === server.heard.says, String(again?.error ?? again?.transcription))

  await picture(window, file)
  window.close()
  await quit(name)
  check(`${name}: no key can be read in the profile`, readableKeys().length === 0, readableKeys().join(', '))
}

async function trialUpdate() {
  const { old, path } = await publicVersion()
  if (old === version) throw new Error(`${version} is the public version already, so there is nothing to update from`)
  say(`\nFrom ${old} to ${version} and back\n`)
  const server = await speechServer()
  try {
    seedProfile()
    await install(path, old)
    await start(`${old}, entering the keys`)
    const window = await settings()
    await evaluate(window, `window.api.settings.save(${JSON.stringify({
      ...KEPT, providerChain: ['selfhosted'], openaiBaseUrl: server.address, openaiApiKey: FAKE_OPENAI, sttApiKey: FAKE_SERVER_KEY
    })}).then(() => true)`)
    window.close()
    await quit(`${old}, entering the keys`)

    await inspect(`${old} before`, old, server, '1-before.png')
    await install(built, version)
    await inspect(`${version} after the update`, version, server, '2-updated.png')
    await install(path, old)
    await inspect(`${old} after going back`, old, server, '3-back.png')
  } finally {
    server.close()
  }
}

const trial = { install: trialInstall, update: trialUpdate }[process.argv[2]]
if (!trial) {
  console.error('Which trial: install or update?')
  process.exit(2)
}
say(`## Windows trial: ${process.argv[2]}\n`)
try {
  await trial()
} catch (err) {
  failed++
  say(`- FAIL stopped: ${err.message}`)
  if (output) console.log(`--- last output of the program ---\n${output}`)
}
say(`\n${failed ? `FAIL: ${failed}` : 'PASS'}`)
writeFileSync(join(report, 'report.md'), lines.join('\n') + '\n')
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
// Node waits for the pipes of a program that is still open.
process.exit(failed ? 1 : 0)
