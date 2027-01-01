import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let dir = ''
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
import { removeUnfinishedSettings } from '../src/main/settingsManager'

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'whisperio-settings-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('removes what a killed program left of a save, and nothing else', () => {
  const now = 1_800_000_000_000
  const stays = [
    'settings.json', 'settings.corrupt-1700000000000.json', 'provider-keys.enc.json', 'settings.json.tmp',
    `settings.json.12.${now - 5_000}.tmp`, // may be in use
    'my settings.json.1.2.tmp', 'settings.json.1.2.tmp.bak'
  ]
  for (const name of [...stays, `settings.json.11.${now - 3_600_000}.tmp`, 'settings.json.7.1700000000000.tmp']) writeFileSync(join(dir, name), '{}')
  removeUnfinishedSettings(now)
  expect(readdirSync(dir).sort()).toEqual(stays.sort())
})

it('does not mind a missing folder', () => {
  rmSync(dir, { recursive: true })
  expect(() => removeUnfinishedSettings()).not.toThrow()
})
