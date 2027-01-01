import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { appId, removeOwnShortcut } from '../src/main/appId'

let appData: string
let shortcut: string
beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'whisperio-id-'))
  shortcut = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk')
  mkdirSync(dirname(shortcut), { recursive: true })
  writeFileSync(shortcut, '')
})
afterEach(() => rmSync(appData, { recursive: true, force: true }))

it('the installed program has the id of its installer, a run from the repository another one', () => {
  expect(readFileSync(join(__dirname, '../../.devops/electron-builder.yml'), 'utf8')).toContain(`appId: ${appId(true)}\n`.trimEnd())
  expect(appId(false)).not.toBe(appId(true))
})

it('a run from the repository takes its own shortcut away', () => {
  expect(removeOwnShortcut(appData, '/repo/electron.exe', 'win32', () => '/repo/Electron.exe')).toBe(true)
  expect(existsSync(shortcut)).toBe(false)
  expect(removeOwnShortcut(appData, '/repo/electron.exe', 'win32', () => '/repo/Electron.exe')).toBe(false)
})

it.each([
  ['of another program', 'win32', () => '/other/electron.exe'],
  ['that cannot be read', 'win32', () => { throw new Error('no') }],
  ['on another system', 'linux', () => '/repo/electron.exe']
])('leaves a shortcut %s alone', (_name, platform, targetOf) => {
  expect(removeOwnShortcut(appData, '/repo/electron.exe', platform, targetOf)).toBe(false)
  expect(existsSync(shortcut)).toBe(true)
})
