// Trials of the installer that was just built, for a throwaway Windows machine in CI:
//   node scripts/ci/windows-installer.mjs install   installs it, starts it twice on an empty profile, uninstalls it
//   node scripts/ci/windows-installer.mjs update    latest public version, then this one, then the public one again,
//                                                   with the same settings, history and keys
//   ... update-not-started   the same step over a public version that was never started
//   ... update-from-app      the way the program does it itself: the installer with its window, started while the
//                            old version is still open (electron-updater's quitAndInstall(false, true))
//   ... update-all-accounts  an installation for all accounts of the computer, from an installer that is given in OLD_SETUP:
//                            to this version by hand, back, and again from the program; where nothing is asked also
//                            silently. The machine is an administrator already, so Windows never asks for permission here,
//                            and what the installer does after that question on other computers is not tried. The desktop
//                            is started again without those rights, as on other computers, to see who starts the program
//   ... update-cancelled     the person changes their mind at the installer's question
// Over an installed version the installers up to 1.7 always ask whether to update, and until then they have forgotten the
// folder of the old version; only the page "for whom" looks it up again. A silent update (/S) with them waits for an
// answer, and after it would work with an empty folder name and close programs that are not Whisperio. So the trials go
// through their pages like a person. Where installer.nsh does not ask (/SD IDOK), silent is tried as well.
// An installer that does not finish is photographed, and the log says what it asks and which files are held.
// It installs programs and writes to the real profile folder, so it refuses to run anywhere else.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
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
/** Installers up to 1.7 always ask, also with /S and when the program itself started them. */
const quiet = readFileSync(join(desktop, 'build', 'installer.nsh'), 'utf8').includes('/SD IDOK')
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
  const folders = [join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles].filter((programs) => existsSync(programs))
    .flatMap((programs) => readdirSync(programs).map((name) => join(programs, name))).filter((dir) => existsSync(join(dir, 'Whisperio.exe')))
  if (folders.length > 1) throw new Error(`Whisperio is installed twice: ${folders.join(', ')}`)
  return folders[0] ?? null
}

const filesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))

/** The version of the installed program, from the .exe itself. */
function installedVersion() {
  const exe = installed() && join(installed(), 'Whisperio.exe')
  if (!exe) return 'none'
  return execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Item -LiteralPath $env:EXE).VersionInfo.ProductVersion'], { encoding: 'utf8', env: { ...process.env, EXE: exe } }).trim().replace(/^(\d+\.\d+\.\d+)\.0$/, '$1')
}

/** Everything that can be seen from outside while an installer stands still. */
function evidence(file) {
  const folder = installed() ?? ''
  say(`\n### ${file}: the installer stands still\n`)
  const held = []
  if (folder) {
    const files = filesIn(folder)
    const longest = files.reduce((a, b) => (b.length > a.length ? b : a), '')
    say(`- NOTE installed now: ${installedVersion()}, ${files.length} files, longest path ${longest.length} characters`)
    // The old uninstaller moves every file away first. Which of them cannot be moved?
    for (const path of files) {
      try {
        renameSync(path, `${path}.probe`)
        renameSync(`${path}.probe`, path)
      } catch (err) {
        held.push(path)
        say(`- NOTE cannot be moved (${err.code}): ${path.slice(folder.length)}`)
      }
    }
    if (!held.length) say('- NOTE every file can be moved')
  }
  const list = join(process.env.RUNNER_TEMP, 'held.txt')
  writeFileSync(list, held.join('\n'))
  try {
    say('```\n' + execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'installer-evidence.ps1'),
      '-Folder', folder, '-Picture', join(report, `${file}.png`), '-Files', list], { encoding: 'utf8', timeout: 90_000 }).trim() + '\n```')
  } catch (err) {
    say(`- NOTE no picture: ${err.message.split('\n')[0]}`)
  }
}

/** The step in which the new installer removes the old version, alone and with the same words, for its exit code. */
async function uninstallAsInstallerDoes() {
  const folder = installed()
  if (!folder) return
  const own = readdirSync(folder).find((name) => /^Uninstall .*\.exe$/.test(name))
  if (!own) return say('- NOTE there is no uninstaller in the folder')
  const copy = join(mkdtempSync(join(process.env.TEMP, 'trial-')), 'old-uninstaller.exe')
  copyFileSync(join(folder, own), copy)
  const began = Date.now()
  const { code } = await run(copy, ['/S', '/KEEP_APP_DATA', '/currentuser', '--updated', `_?=${folder}`], 60_000)
  say(`- NOTE the old uninstaller alone: exit code ${code} after ${Date.now() - began} ms, version now: ${installedVersion()}, files left: ${existsSync(folder) ? filesIn(folder).length : 0}`)
}

/** Runs an installer. `standing` is called when it has not ended in time, before it is stopped. */
function run(program, args, limit, standing) {
  return new Promise((done, fail) => {
    const child = spawn(program, args, { stdio: 'ignore', windowsVerbatimArguments: true })
    const timer = setTimeout(() => {
      try { standing?.() } finally {
        try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }) } catch { /* it ended just now */ }
      }
    }, limit)
    child.on('error', fail)
    child.on('exit', (code) => { clearTimeout(timer); done({ code }) })
  })
}

const OK = 1
const CANCEL = 2
const LOOK = 0
/** What the installer's window with `text` says after pressing `button` there, or '' when there was none. */
function dialog(text, button, seconds) {
  const shell = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'answer-installer.ps1'),
    '-Process', 'Whisperio-Setup', '-Text', text, '-Button', String(button), '-Seconds', String(seconds)], { stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  shell.stdout.on('data', (chunk) => { said += chunk })
  const seen = new Promise((done) => shell.on('exit', () => done(said.startsWith('SEEN') ? said.slice(5).trim() : '')))
  return { seen, stop: () => shell.kill() }
}
const QUESTION = 'is already installed'

/** How many Whisperios run; its helper processes do not count. */
const programs = () => Number(execFileSync('powershell', ['-NoProfile', '-Command',
  "@(Get-CimInstance Win32_Process -Filter \"Name='Whisperio.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' }).Count"], { encoding: 'utf8' }).trim())

const rightsOf = (name) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'process-rights.ps1'), '-Name', name], { encoding: 'utf8' })
  .trim().split(/\r?\n/).filter(Boolean)

/** True once the desktop belongs to a person without the rights of an administrator. */
let personsDesktop = false
function endDesktop() {
  execFileSync('reg', ['add', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', '/v', 'AutoRestartShell', '/t', 'REG_DWORD', '/d', '0', '/f'], { stdio: 'ignore' })
  execFileSync('taskkill', ['/F', '/IM', 'explorer.exe'], { stdio: 'ignore' })
}
async function desktopOfAPerson() {
  say(`- NOTE the desktop before: ${rightsOf('explorer.exe').join('; ')}`)
  endDesktop()
  await until('the desktop is gone', 20, () => !rightsOf('explorer.exe').length)
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'start-as-person.ps1'), '-Program', 'C:\\Windows\\explorer.exe'], { stdio: 'ignore' })
  let now = []
  const readable = () => { now = rightsOf('explorer.exe'); return now.length > 0 && !now.some((line) => line.includes(' unknown ')) }
  await until('the desktop is back', 60, readable).catch(() => {})
  await sleep(5000)
  personsDesktop = now.length > 0 && now.every((line) => line.includes(' person '))
  check('the desktop runs without the rights of an administrator', personsDesktop, now.join('; '))
}

/** The installer is an administrator. What it starts for the person must not be. Older versions are only noted. */
function startedForThePerson(name) {
  if (!personsDesktop) return
  const found = rightsOf('Whisperio.exe')
  if (name === version) check(`${name} runs with the rights of the person, not of an administrator`, found.length > 0 && found.every((line) => line.includes(' person ')), found.join('; ') || 'it does not run')
  else say(`- NOTE ${name} started by its installer: ${found.join('; ')}`)
}

/** Ends a program that the installer started, which has no port to ask it politely. */
async function endStarted() {
  try { execFileSync('taskkill', ['/F', '/T', '/IM', 'Whisperio.exe'], { stdio: 'ignore' }) } catch { /* none */ }
  await until('Whisperio is gone', 20, () => !running())
}

/** Goes through the pages of an open installer: each has to come, and gets the button that is chosen already. */
async function pages(name, file, texts) {
  for (const text of texts) {
    const seen = await dialog(text, LOOK, 90).seen
    check(`${name}: the page "${text}" comes`, seen !== '')
    if (!seen) {
      evidence(file)
      throw new Error('The installer does not go on')
    }
    look(`${file}-${texts.indexOf(text) + 1}`)
    await dialog(text, OK, 10).seen
    if (text !== QUESTION) continue
    let times = 1
    for (await sleep(1000); await dialog(QUESTION, OK, 4).seen; await sleep(1000)) times++
    check(`${name}: it asks once whether to update`, times === 1, String(times))
  }
}
const FOR_WHOM = 'make this software available'
const FOLDER = 'Choose Install Location'
const LAST = 'Completing'

/** After the last page: the new version is in the same folder, and runs once. */
async function finished(name, home, left) {
  const end = await Promise.race([left, sleep(30_000, null)])
  check(`${name}: the installer closes after Finish`, end !== null)
  check(`${name} is installed`, installedVersion() === name, installedVersion())
  check(`${name} is in the folder of the old version`, installed() === home, String(installed()))
  await until('', 20, () => running()).catch(() => {})
  await sleep(8000)
  const open = programs()
  check(`${name} is started for the person, and only once`, open === 1, String(open))
  startedForThePerson(name)
}

let accounts = '/currentuser'
async function install(setup, name) {
  const home = installed()
  if (home && !(quiet && name === version)) {
    const installer = spawn(setup, [], { stdio: 'ignore' })
    const left = new Promise((done) => installer.on('exit', (code) => done({ code })))
    await pages(name, `by-hand-${name}`, [QUESTION, FOR_WHOM, FOLDER, LAST])
    await finished(name, home, left)
    await endStarted()
    return
  }
  const question = home ? dialog(QUESTION, LOOK, 100) : null
  const began = Date.now()
  let stood = false
  const { code } = await run(setup, ['/S', accounts], 120_000, () => {
    stood = true
    evidence(`installing-${name}`)
  })
  question?.stop()
  if (question) check(`${name}: the silent installer asks nothing`, (await question.seen) === '')
  const now = installedVersion()
  check(`${name} installs silently`, !stood && code === 0 && now === name, `exit code ${code}, ${stood ? 'stood still' : 'ended by itself'}, installed is ${now}`)
  if (!stood && code === 0) say(`- NOTE that took ${Math.round((Date.now() - began) / 1000)} s`)
  if (now !== name) {
    await uninstallAsInstallerDoes()
    throw new Error(`${name} is not installed, so the rest would say nothing`)
  }
  if (!home) return
  check(`${name} is in the folder of the old version`, installed() === home, String(installed()))
  await sleep(5000)
  const open = programs()
  say(`- NOTE after the silent update ${open} Whisperio runs`)
  if (open) await endStarted()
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
  await evaluate(window, "window.api.settings.save({ transcriptionLanguage: 'pl' }).then(() => true)")
  window.close()
  await quit('the first start')

  await start('the second start')
  const again = await settings()
  check('it starts again on the same profile', (await evaluate(again, 'window.api.window.getVersion()')) === version)
  await picture(again, 'second-start.png')
  again.close()
  await quit('the second start')

  // With the uninstaller, which exists only in an installed folder.
  const icons = spawnSync(process.execPath, [join(desktop, 'scripts', 'check-icons.mjs'), installed()], { encoding: 'utf8' })
  check('no old icon is in the installed folder', icons.status === 0, icons.stdout)

  const before = filesIn(profile).map((path) => path.slice(profile.length))
  check('there are settings to lose', existsSync(join(profile, 'settings.json')))
  const folder = installed()
  const uninstaller = readdirSync(folder).find((name) => /^Uninstall .*\.exe$/.test(name))
  spawn(join(folder, uninstaller), ['/S', '/currentuser'], { stdio: 'ignore' })
  // It goes on as a copy of itself, so its exit says nothing.
  const gone = await until('', 60, () => !existsSync(join(folder, 'Whisperio.exe'))).catch(() => false)
  check('it uninstalls silently', gone)
  await sleep(5000) // whatever it still deletes
  const lost = before.filter((path) => !existsSync(profile + path))
  check('uninstalling leaves the profile alone', lost.length === 0, lost.slice(0, 10).join(', '))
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

/** The public version with settings, history and keys. It is left open. */
async function prepare(old, path, server) {
  seedProfile()
  await install(path, old)
  await start(`${old}, entering the keys`)
  const window = await settings()
  await evaluate(window, `window.api.settings.save(${JSON.stringify({
    ...KEPT, providerChain: ['selfhosted'], openaiBaseUrl: server.address, openaiApiKey: FAKE_OPENAI, sttApiKey: FAKE_SERVER_KEY
  })}).then(() => true)`)
  window.close()
}

async function trialUpdate() {
  const { old, path } = await publicVersion()
  if (old === version) throw new Error(`${version} is the public version already, so there is nothing to update from`)
  say(`\nFrom ${old} to ${version} and back\n`)
  const server = await speechServer()
  try {
    await prepare(old, path, server)
    await quit(`${old}, entering the keys`)

    await inspect(`${old} before`, old, server, '1-before.png')
    await install(built, version)
    await inspect(`${version} after the update`, version, server, '2-updated.png')
    await install(path, old)
    await inspect(`${old} after going back`, old, server, '3-back.png')
    await install(built, version)
    await inspect(`${version} after the second update`, version, server, '4-again.png')
  } finally {
    server.close()
  }
}

async function trialUpdateNotStarted() {
  const { old, path } = await publicVersion()
  await install(path, old)
  await install(built, version)
}

/** What is on the screen, in words and as a picture. */
function look(file) {
  say('```\n' + execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'installer-evidence.ps1'),
    '-Folder', installed() ?? '', '-Picture', join(report, `${file}.png`)], { encoding: 'utf8', timeout: 90_000 }).trim() + '\n```')
}

/** Starts the built installer and closes the program, as electron-updater does. */
async function installerFromApp(args) {
  const installer = spawn(built, args, { stdio: 'ignore' })
  const left = new Promise((done) => installer.on('exit', (code) => done({ code })))
  await closeApp(PORT).catch(() => {})
  return { left, stop: () => { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(installer.pid)], { stdio: 'ignore' }) } catch { /* it ended */ } } }
}

async function trialUpdateFromApp() {
  const { old, path } = await publicVersion()
  const server = await speechServer()
  try {
    await prepare(old, path, server)
    const home = installed()
    const installer = await installerFromApp(['--updated', '--force-run'])
    await pages(version, 'from-app', [...(quiet ? [] : [QUESTION]), ...(quiet && accounts === '/currentuser' ? [] : [FOR_WHOM]), LAST])
    await finished(version, home, installer.left)
    look('after-finish')
    await endStarted()
    await inspect(`${version} after its own update`, version, server, 'updated.png')
  } finally {
    server.close()
  }
}

/** One installation as Windows sees it: one entry in its list of apps and one shortcut for each place. */
function oneInstallation(name) {
  const found = execFileSync('powershell', ['-NoProfile', '-Command', `
    foreach ($key in 'HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node') {
      Get-ChildItem "$key\\Microsoft\\Windows\\CurrentVersion\\Uninstall" -ErrorAction SilentlyContinue | Get-ItemProperty |
        Where-Object { $_.DisplayName -like 'Whisperio*' } | ForEach-Object { "app: $($key.Substring(0, 4)) $($_.DisplayName)" }
    }
    foreach ($place in 'Programs', 'CommonPrograms', 'DesktopDirectory', 'CommonDesktopDirectory') {
      Get-ChildItem ([Environment]::GetFolderPath($place)) -Recurse -Filter '*hisperio*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
        "shortcut: $place $($_.Name)"
        # One bit in the file is the box "Run as administrator".
        if ([IO.File]::ReadAllBytes($_.FullName)[0x15] -band 0x20) { "as administrator: $($_.FullName)" }
      }
    }
    foreach ($key in 'HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node') {
      $run = Get-Item "$key\\Microsoft\\Windows\\CurrentVersion\\Run" -ErrorAction SilentlyContinue
      if ($run) { $run.GetValueNames() | Where-Object { $run.GetValue($_) -like '*hisperio*' } | ForEach-Object { "start: $($key.Substring(0, 4)) $($run.GetValue($_))" } }
      $layers = Get-Item "$key\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers" -ErrorAction SilentlyContinue
      if ($layers) { $layers.GetValueNames() | Where-Object { $_ -like '*hisperio*' -and $layers.GetValue($_) -like '*RUNASADMIN*' } | ForEach-Object { "as administrator: $_" } }
    }`], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean)
  say(`- NOTE ${name}: ${found.join('; ')}`)
  const apps = found.filter((line) => line.startsWith('app:'))
  check(`${name}: one entry in the list of apps, for all accounts`, apps.length === 1 && apps[0].includes('HKLM') && apps[0].includes(name), apps.join('; '))
  const menu = found.filter((line) => line.startsWith('shortcut:') && line.includes('Programs'))
  check(`${name}: one shortcut in the Start menu`, menu.length === 1, menu.join('; '))
  const starts = found.filter((line) => line.startsWith('start:'))
  check(`${name}: it starts with Windows once, for the person who wanted that`, starts.length === 1 && starts[0].startsWith('start: HKCU') && starts[0].toLowerCase().includes(String(installed()).toLowerCase()), starts.join('; '))
  const admin = found.filter((line) => line.startsWith('as administrator:'))
  check(`${name}: nothing says that it has to run as an administrator`, admin.length === 0, admin.join('; '))
  check(`${name}: it is in Program Files, and nowhere else`, installed()?.startsWith(process.env.ProgramFiles) === true, String(installed()))
}

async function trialUpdateAllAccounts() {
  const path = process.env.OLD_SETUP
  const old = /Whisperio-Setup-(.+)\.exe$/.exec(path ?? '')?.[1]
  if (!old || !existsSync(path)) throw new Error('OLD_SETUP does not name an installer')
  accounts = '/allusers'
  const server = await speechServer()
  const byHand = async (setup, name, picture) => {
    const home = installed()
    const installer = spawn(setup, [], { stdio: 'ignore' })
    const left = new Promise((done) => installer.on('exit', (code) => done({ code })))
    await pages(name, `by-hand-${picture}`, [QUESTION, FOR_WHOM, FOLDER, LAST])
    await finished(name, home, left)
    await endStarted()
    oneInstallation(name)
    await inspect(`${name}, ${picture}`, name, server, `${picture}.png`)
  }
  try {
    await prepare(old, path, server)
    await quit(`${old}, entering the keys`)
    oneInstallation(old)
    await desktopOfAPerson()
    await inspect(`${old} before`, old, server, '1-before.png')
    await byHand(built, version, '2-updated')
    await byHand(path, old, '3-back')

    await start(old)
    const home = installed()
    const installer = await installerFromApp(['--updated', '--force-run'])
    await pages(version, 'from-app', [...(quiet ? [] : [QUESTION]), FOR_WHOM, LAST])
    await finished(version, home, installer.left)
    await endStarted()
    oneInstallation(version)
    await inspect(`${version}, from the program`, version, server, '4-from-app.png')
    if (!quiet) return

    await byHand(path, old, '5-back-again')
    const question = dialog(QUESTION, LOOK, 60)
    const { code } = await run(built, ['/S', '--updated'], 120_000, () => evidence('silent'))
    question.stop()
    check(`${version}: the silent update for all accounts asks nothing`, code === 0 && (await question.seen) === '', `exit code ${code}`)
    check(`${version} is installed silently in the same folder`, installedVersion() === version && installed() === home, `${installedVersion()} in ${installed()}`)
    await until('', 20, () => running()).catch(() => {})
    await sleep(5000)
    check(`${version} is started once after the silent update`, programs() === 1, String(programs()))
    startedForThePerson(version)
    if (running()) await endStarted()
    oneInstallation(version)
    await inspect(`${version}, silently`, version, server, '6-silently.png')

    endDesktop()
    const alone = await run(built, ['/S', '--updated'], 120_000, () => evidence('no-desktop'))
    await sleep(8000)
    check(`${version}: where there is no desktop, the silent update starts nothing`, alone.code === 0 && programs() === 0, `exit code ${alone.code}, ${rightsOf('Whisperio.exe').join('; ')}`)
  } finally {
    server.close()
  }
}

async function trialUpdateCancelled() {
  const { old, path } = await publicVersion()
  const server = await speechServer()
  try {
    await prepare(old, path, server)
    const question = dialog(QUESTION, CANCEL, 60)
    // Where the program's own update no longer asks, a person who starts the installer by hand is still asked.
    const installer = await installerFromApp(quiet ? [] : ['--updated', '--force-run'])
    check('the installer asks first', (await question.seen) !== '')
    const end = await Promise.race([installer.left, sleep(30_000, null)])
    check('the installer closes after Cancel', end !== null)
    if (!end) {
      evidence('update-cancelled')
      installer.stop()
    }
    check(`${old} stays installed`, installedVersion() === old, installedVersion())
    say(`- NOTE after Cancel ${programs()} Whisperio runs`)
    if (running()) await endStarted()
    await inspect(`${old} after Cancel`, old, server, 'cancelled.png')
  } finally {
    server.close()
  }
}

const trials = { install: trialInstall, update: trialUpdate, 'update-not-started': trialUpdateNotStarted, 'update-from-app': trialUpdateFromApp, 'update-all-accounts': trialUpdateAllAccounts, 'update-cancelled': trialUpdateCancelled }
const trial = trials[process.argv[2]]
if (!trial) {
  console.error(`Which trial: ${Object.keys(trials).join(', ')}?`)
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
