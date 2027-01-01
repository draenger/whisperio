import { createHash } from 'crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { expect, it } from 'vitest'
import { check, oldPictures, picturesOf } from '../scripts/check-icons.mjs'

const desktop = resolve(__dirname, '..')
const ico = readFileSync(join(desktop, 'build/icon.ico'))

it('the old purple icon is nowhere in what the app is built from', () => {
  for (const folder of ['build', 'icons', 'src']) {
    expect(check([join(desktop, folder)]).wrong).toEqual([])
  }
})

it('the window, the installer and the tray start from one icon', () => {
  expect(readFileSync(join(desktop, 'icons/whisperio.ico')).equals(ico)).toBe(true)
  const config = readFileSync(join(desktop, '../.devops/electron-builder.yml'), 'utf8')
  for (const place of ['  icon', 'installerIcon', 'uninstallerIcon', 'installerHeaderIcon']) expect(config).toContain(`${place}: build/icon.ico`)
})

it('finds a picture in the middle of a file, and only the whole one', () => {
  const picture = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7) % 251))
  const list = [[300, picture.subarray(0, 24).toString('hex'), createHash('sha256').update(picture).digest('hex').slice(0, 32)]]
  expect(oldPictures(Buffer.concat([Buffer.alloc(1000, 1), picture, Buffer.alloc(9), picture]), list)).toBe(2)
  expect(oldPictures(Buffer.concat([picture.subarray(0, 299), Buffer.alloc(1000, 1)]), list)).toBe(0)
})

it('a program without the new icon is refused too, for example with the one of Electron', () => {
  const dir = mkdtempSync(join(tmpdir(), 'icons-'))
  try {
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, 'app', 'Whisperio.exe'), Buffer.concat([Buffer.from('MZ'), ...picturesOf(ico)]))
    writeFileSync(join(dir, 'app', 'notes.txt'), 'x')
    expect(check([dir])).toEqual({ files: 2, exes: 1, wrong: [] })
    writeFileSync(join(dir, 'app', 'Uninstall Whisperio.exe'), 'MZ')
    expect(check([dir]).wrong).toEqual([expect.stringMatching(/Uninstall Whisperio\.exe: 11 pictures of the new icon are missing$/)])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
