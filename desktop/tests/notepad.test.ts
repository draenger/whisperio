import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const h = vi.hoisted(() => ({ dir: '', storage: true, lost: false }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir },
  safeStorage: {
    isEncryptionAvailable: () => h.storage,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from(`ENC:${s}`),
    decryptString: (b: Buffer) => {
      if (h.lost) throw new Error('no key')
      return b.toString().slice(4)
    }
  }
}))

import { deletePage, eraseNotepad, pageDays, readPage, sealNotepad, startNewNotepad, writePage } from '../src/main/notepad'
import { deleteAllRecordings, deleteOlderThan, deleteRecordingsByDate, resetLockedHistory, saveRecording, setEncryptHistoryReader, setHistoryEncryption } from '../src/main/recordingStore'
import { shredDataKey } from '../src/main/dataVault'

const DAY = '2020-01-02'
/** Everything readable in the folder of the app, whatever the file is called. */
const onDisk = (): string => {
  const read = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((f) => (f.isDirectory() ? read(join(dir, f.name)) : readFileSync(join(dir, f.name), 'latin1'))).join('\n')
  return read(h.dir)
}

let n = 0
beforeEach(() => {
  h.dir = join(tmpdir(), `whisperio-pad-${process.pid}-${Date.now()}-${n++}`)
  mkdirSync(h.dir, { recursive: true })
  Object.assign(h, { storage: true, lost: false })
  setEncryptHistoryReader(() => false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  setEncryptHistoryReader(null)
  rmSync(h.dir, { recursive: true, force: true })
})
const encrypt = async (on: boolean): Promise<void> => {
  setEncryptHistoryReader(() => on)
  expect((await setHistoryEncryption(on)).ok).toBe(true)
  expect(sealNotepad()).toBe(true)
}

describe('the notepad', () => {
  it('keeps pages, leaves nothing else behind, and does not write over another window', () => {
    expect(readPage(DAY)).toBe('')
    expect(writePage(DAY, 'one', '')).toBe('saved')
    expect(writePage(DAY, 'two', '')).toBe('changed')
    expect(writePage(DAY, 'one', '')).toBe('saved') // the same save twice
    expect(readPage(DAY)).toBe('one')
    expect(readdirSync(h.dir).filter((f) => f.startsWith('notepad'))).toEqual(['notepad.json'])
    for (const bad of ['week-2026-12-28', '__proto__', '', null]) expect(() => writePage(bad, 'x', '')).toThrow()
    expect(() => writePage(DAY, 'x'.repeat(200_001), 'one')).toThrow()
  })

  it.each([false, true])('no deletion of recordings touches it (encrypted: %s)', async (on) => {
    if (on) await encrypt(true)
    await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
    writePage(DAY, 'MINE', '')
    await deleteOlderThan(1, 'all')
    await deleteRecordingsByDate(DAY)
    expect(readPage(DAY)).toBe('MINE')
    await deleteAllRecordings() // destroys the key of the history
    expect(readPage(DAY)).toBe('MINE')
    expect(writePage(DAY, 'MINE too', 'MINE')).toBe('saved')
  })

  it('is encrypted and decrypted with the history, and no readable copy stays', async () => {
    writePage(DAY, 'MINE', '')
    expect(onDisk()).toContain('MINE')
    await encrypt(true)
    expect(onDisk()).not.toContain('MINE')
    expect(readPage(DAY)).toBe('MINE')
    writePage(DAY, 'MINE again', 'MINE')
    expect(onDisk()).not.toContain('MINE')
    await encrypt(false)
    expect(onDisk()).toContain('MINE again')
  })

  // Windows does not replace a file that is open, and this test holds it open to read the old bytes (same as in secureDelete.test.ts).
  it.skipIf(process.platform === 'win32')('what was replaced is overwritten, also when the page only changed', () => {
    writePage(DAY, 'MINE and a secret', '')
    const old = join(h.dir, 'second-name')
    linkSync(join(h.dir, 'notepad.json'), old)
    writePage('2020-01-03', 'x', '') // another name still holds it: only unlinked, never zeroed
    expect(readFileSync(old, 'utf8')).toContain('a secret')
    rmSync(old)
    const fd = openSync(join(h.dir, 'notepad.json'), 'r')
    writePage(DAY, 'MINE', 'MINE and a secret')
    const was = Buffer.alloc(fstatSync(fd).size)
    readSync(fd, was, 0, was.length, 0)
    closeSync(fd)
    expect(was.every((byte) => byte === 0)).toBe(true)
  })

  it('what is encrypted stays so while the history is not done yet', () => {
    writePage(DAY, 'MINE', '')
    expect(sealNotepad(true)).toBe(true) // the first half of switching it on
    writePage(DAY, 'MINE again', 'MINE')
    expect(onDisk()).not.toContain('MINE')
    expect(sealNotepad()).toBe(true) // it was not switched on after all
    expect(onDisk()).toContain('MINE again')
  })

  it('is not written in the clear when the history is encrypted and the secure storage is gone', async () => {
    await encrypt(true)
    h.storage = false
    expect(() => writePage(DAY, 'MINE', '')).toThrow()
    expect(onDisk()).not.toContain('MINE')
    h.storage = true
    writePage(DAY, 'MINE', '')
    await encrypt(false)
    h.storage = false
    expect(sealNotepad(true)).toBe(false) // so the switch says that it did not work
    expect(readPage(DAY)).toBe('MINE')
  })

  it('is encrypted when nobody can say whether the history is', () => {
    setEncryptHistoryReader(() => { throw new Error('settings unreadable') })
    expect(writePage(DAY, 'MINE', '')).toBe('saved')
    expect(onDisk()).not.toContain('MINE')
    expect(readPage(DAY)).toBe('MINE')
  })

  it('a file that cannot be opened is never written over, and is kept when a new one is started', async () => {
    await encrypt(true)
    writePage(DAY, 'MINE', '')
    h.lost = true
    const before = readFileSync(join(h.dir, 'notepad.json'), 'utf8')
    for (const use of [() => readPage(DAY), () => pageDays(), () => writePage(DAY, 'x', '')]) expect(use).toThrow()
    expect(readFileSync(join(h.dir, 'notepad.json'), 'utf8')).toBe(before)
    startNewNotepad()
    expect(readPage(DAY)).toBe('')
    const aside = readdirSync(h.dir).find((f) => f.startsWith('notepad.unreadable-'))!
    expect(readFileSync(join(h.dir, aside), 'utf8')).toBe(before)
    eraseNotepad()
    expect(readdirSync(h.dir).filter((f) => f.startsWith('notepad'))).toEqual([])
  })

  it('a new one is not started while the old one can be opened; a damaged one gets encrypted too', () => {
    writePage(DAY, 'MINE', '')
    startNewNotepad()
    expect(readPage(DAY)).toBe('MINE')
    writeFileSync(join(h.dir, 'notepad.json'), '{"pages":{"2020-01-02":{"text":"MINE')
    expect(() => readPage(DAY)).toThrow()
    expect(sealNotepad(true)).toBe(true)
    expect(onDisk()).not.toContain('MINE')
  })

  it('survives the reset of a history whose key is lost', async () => {
    await encrypt(true)
    await saveRecording(Buffer.from('a'), { duration: 1, provider: 'openai' })
    writePage(DAY, 'MINE', '')
    shredDataKey()
    expect((await resetLockedHistory()).ok).toBe(true)
    setEncryptHistoryReader(() => false)
    expect(sealNotepad()).toBe(true)
    expect(readPage(DAY)).toBe('MINE')
  })

  it('deletes one page, or all of it with what a crash left', () => {
    writePage(DAY, 'GONE', '')
    writePage('2020-01-03', 'STAYS', '')
    deletePage(DAY)
    expect(pageDays()).toEqual(['2020-01-03'])
    expect(onDisk()).not.toContain('GONE')
    writeFileSync(join(h.dir, 'notepad.json.tmp'), 'STAYS')
    writeFileSync(join(h.dir, 'settings.json'), '{}')
    eraseNotepad()
    expect(onDisk()).not.toContain('STAYS')
    expect(existsSync(join(h.dir, 'settings.json'))).toBe(true)
  })
})
