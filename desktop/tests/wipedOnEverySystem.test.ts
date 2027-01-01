import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Three tests read the old bytes through a file that they keep open (secureDelete, notepad, recordingStore-secureDelete).
 * Windows does not replace an open file, so they do not run there. This looks at the file in the moment before it is
 * deleted, which works on every system: what is on the disk then must be zeros.
 */
const h = vi.hoisted(() => ({ dir: '', last: new Map<string, Buffer>() }))
vi.mock('electron', () => ({
  app: { getPath: () => h.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from(`ENC:${s}`),
    decryptString: (b: Buffer) => b.toString().slice(4)
  }
}))
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  return {
    ...real,
    unlinkSync: (path: string) => {
      if (real.existsSync(path)) h.last.set(String(path).split(/[\\/]/).pop()!, real.readFileSync(path))
      return real.unlinkSync(path)
    }
  }
})

import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { writePage } from '../src/main/notepad'
import { saveRecording, setEncryptHistoryReader, setHistoryEncryption } from '../src/main/recordingStore'
import { secureDeleteFile, WIPE_SUFFIX } from '../src/main/secureDelete'
import { forgetSettingsForTests } from '../src/main/settingsManager'

const DAY = '2020-01-02'
const SECRET = 'a secret that must not stay on the disk'
const isZeros = (bytes: Buffer | undefined, length: number): void => {
  expect(bytes?.length).toBe(length)
  expect(bytes!.every((b) => b === 0)).toBe(true)
}

const root = mkdtempSync(join(tmpdir(), 'whisperio-wiped-'))
let n = 0
beforeEach(() => {
  h.dir = join(root, String(n++))
  mkdirSync(h.dir)
  h.last.clear()
  forgetSettingsForTests()
  setEncryptHistoryReader(() => false)
})
afterAll(() => {
  setEncryptHistoryReader(null)
  rmSync(root, { recursive: true, force: true })
})

describe('the old text is zeros when its file is deleted', () => {
  it('a file, over its whole length', () => {
    const path = join(h.dir, 'a.webm')
    const text = SECRET.repeat(3000) // more than one piece of 64 KB
    writeFileSync(path, text)
    expect(secureDeleteFile(path)).toBe('wiped')
    isZeros(h.last.get('a.webm'), text.length)
  })

  it('a page of the notepad that was changed', () => {
    writePage(DAY, SECRET, '')
    const length = readFileSync(join(h.dir, 'notepad.json')).length
    h.last.clear()
    writePage(DAY, 'short', SECRET)
    isZeros(h.last.get(`notepad.json${WIPE_SUFFIX}`), length)
  })

  it('a page that still has another name is left alone: only the name goes', () => {
    writePage(DAY, SECRET, '')
    const other = join(h.dir, 'second-name')
    linkSync(join(h.dir, 'notepad.json'), other)
    writePage(DAY, 'short', SECRET)
    expect(readFileSync(other, 'utf8')).toContain(SECRET)
  })

  it('the history when it is encrypted', async () => {
    await saveRecording(Buffer.from('audio'), { duration: 1, provider: 'openai', transcription: SECRET, status: 'completed' })
    const length = readFileSync(join(h.dir, 'recordings', 'index.json')).length
    setEncryptHistoryReader(() => true)
    h.last.clear()
    expect(await setHistoryEncryption(true)).toEqual({ ok: true })
    isZeros(h.last.get(`index.json${WIPE_SUFFIX}`), length)
    expect(readFileSync(join(h.dir, 'recordings', 'index.json'), 'utf8')).not.toContain(SECRET)
  })
})
