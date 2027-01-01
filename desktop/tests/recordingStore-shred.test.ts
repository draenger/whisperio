import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import { mkdirSync, rmSync, existsSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'

const testDir = join(tmpdir(), `whisperio-shred-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)

// Records the order of destructive calls: key shred vs file deletion.
const h = vi.hoisted(() => ({ calls: [] as string[], failKeyDelete: false, failIndexRename: false, stuck: null as string | null }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => testDir) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => {
      const t = b.toString('utf-8')
      if (!t.startsWith('ENC:')) throw new Error('cannot decrypt')
      return t.slice(4)
    }
  }
}))

vi.mock('../src/main/dataVault', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/dataVault')>()
  return {
    ...real,
    shredDataKey: () => {
      h.calls.push('shred-key')
      return real.shredDataKey()
    }
  }
})

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  return {
    ...real,
    renameSync: (a: string, b: string) => {
      if (h.failIndexRename && String(a).endsWith('index.json')) throw new Error('EBUSY: locked by AV')
      return real.renameSync(a, b)
    },
    unlinkSync: (p: string) => {
      if (h.failKeyDelete && String(p).endsWith('data-vault.key')) throw new Error('EPERM')
      if (h.stuck && String(p).endsWith(h.stuck)) throw new Error('stuck by AV')
      if (String(p).endsWith('.webm')) h.calls.push('unlink-audio')
      if (String(p).endsWith('index.json')) h.calls.push('unlink-index')
      return real.unlinkSync(p)
    }
  }
})

import {
  saveRecording,
  getRecordings,
  deleteAllRecordings,
  setHistoryEncryption,
  getHistoryEncryptionStatus,
  setEncryptHistoryReader,
  resetLockedHistory,
  sweepShreddedOrphans,
  isValidOrphanName,
  KeyShredError,
  getEncryptionProgress,
  migrateAudio
} from '../src/main/recordingStore'
import { loadSettings, forgetSettingsForTests } from '../src/main/settingsManager'
import { shredDataKey } from '../src/main/dataVault'
import { writeFileSync, unlinkSync } from 'fs'

const RECORDINGS_DIR = join(testDir, 'recordings')
const INDEX = join(RECORDINGS_DIR, 'index.json')

function audioCount(): number {
  return existsSync(RECORDINGS_DIR) ? readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('.webm')).length : 0
}

async function seed(): Promise<void> {
  await saveRecording(Buffer.from('audio'), {
    duration: 1,
    provider: 'openai',
    transcription: 'secret words',
    status: 'completed'
  })
}

describe('recordingStore - erase = crypto-shred, locked reset, progress (D3)', () => {
  beforeEach(() => {
    forgetSettingsForTests() // the folder is a new one
    setEncryptHistoryReader(null)
    if (existsSync(testDir)) rmSync(testDir, { recursive: true })
    mkdirSync(testDir, { recursive: true })
    shredDataKey()
    h.calls.length = 0
    h.failKeyDelete = false
    h.failIndexRename = false
    h.stuck = null
  })
  afterEach(() => {
    setEncryptHistoryReader(null)
    shredDataKey()
    if (existsSync(testDir)) rmSync(testDir, { recursive: true })
  })

  it('erase while encrypted destroys the key BEFORE deleting any file', async () => {
    await seed()
    await seed()
    expect(await setHistoryEncryption(true)).toEqual({ ok: true })
    h.calls.length = 0
    await deleteAllRecordings()
    expect(h.calls[0]).toBe('shred-key')
    expect(h.calls).toContain('unlink-audio')
    expect(h.calls.indexOf('shred-key')).toBeLessThan(h.calls.indexOf('unlink-audio'))
    expect(h.calls.indexOf('shred-key')).toBeLessThan(h.calls.indexOf('unlink-index'))
    expect(audioCount()).toBe(0)
    expect(existsSync(INDEX)).toBe(false)
    expect(getRecordings()).toEqual([])
  })

  it('erase with encryption OFF does not shred and keeps a readable empty index', async () => {
    await seed()
    h.calls.length = 0
    await deleteAllRecordings()
    expect(h.calls).not.toContain('shred-key')
    expect(audioCount()).toBe(0)
    expect(JSON.parse(readFileSync(INDEX, 'utf-8'))).toEqual({ recordings: [] })
  })

  it('resetLockedHistory refuses when history is readable', async () => {
    await seed()
    expect((await resetLockedHistory()).ok).toBe(false)
    expect(getRecordings()).toHaveLength(1)
  })

  it('resetLockedHistory wipes a locked history, shreds first, turns encryption OFF and starts fresh', async () => {
    await seed()
    await setHistoryEncryption(true)
    shredDataKey() // key lost while the index is sealed
    h.calls.length = 0
    expect(getHistoryEncryptionStatus().locked).toBe(true)
    expect(getEncryptionProgress().state).toBe('locked')
    expect((await resetLockedHistory()).ok).toBe(true)
    expect(h.calls[0]).toBe('shred-key')
    expect(audioCount()).toBe(0)
    expect(existsSync(INDEX)).toBe(false)
    expect(loadSettings().encryptHistory).toBe(false)
    expect(getHistoryEncryptionStatus()).toEqual({ enabled: false, sealedOnDisk: false, locked: false })
    await seed()
    expect(getRecordings()).toHaveLength(1)
  })

  it('getEncryptionProgress counts converted audio', async () => {
    await seed()
    await seed()
    expect(getEncryptionProgress()).toEqual({ state: 'off', done: 2, total: 2 })
    await setHistoryEncryption(true)
    expect(getEncryptionProgress()).toEqual({ state: 'on', done: 0, total: 2 })
    await migrateAudio('encrypt')
    expect(getEncryptionProgress()).toEqual({ state: 'on', done: 2, total: 2 })
  })

  it('erase aborts BEFORE deleting any file when the key delete fails, and reports it', async () => {
    await seed()
    await setHistoryEncryption(true)
    h.failKeyDelete = true
    await expect(deleteAllRecordings()).rejects.toBeInstanceOf(KeyShredError)
    expect(audioCount()).toBe(1)
    expect(existsSync(INDEX)).toBe(true)
    expect(h.calls).not.toContain('unlink-audio')
    expect(h.calls).not.toContain('unlink-index')
    h.failKeyDelete = false
    expect(getRecordings()).toHaveLength(1) // key survived, history still readable
  })

  it('reset aborts without deleting files when the key delete fails', async () => {
    await seed()
    await setHistoryEncryption(true)
    // lose the ability to open: corrupt the cached key by replacing key file content
    const keyFile = join(testDir, 'data-vault.key')
    writeFileSync(keyFile, 'garbage')
    shredDataKey() // clears cache; fails? real delete works here, so recreate the file
    writeFileSync(keyFile, 'garbage')
    h.failKeyDelete = true
    expect(getHistoryEncryptionStatus().locked).toBe(true)
    expect((await resetLockedHistory(true)).ok).toBe(false)
    expect(audioCount()).toBe(1)
    expect(existsSync(INDEX)).toBe(true)
    expect(loadSettings().encryptHistory).toBe(true)
  })

  it('reset is refused for an unparsable PLAIN index (no sealed data): files intact', async () => {
    await seed()
    writeFileSync(INDEX, '{ truncated plain json')
    h.failIndexRename = true // AV keeps it from being moved aside -> D1 copies it aside, reads as empty (not locked)
    expect(getHistoryEncryptionStatus().locked).toBe(false)
    expect((await resetLockedHistory()).ok).toBe(false)
    expect(audioCount()).toBe(1)
    expect(existsSync(INDEX)).toBe(true)
    expect(h.calls).not.toContain('shred-key')
  })

  it('locked reset also deletes index.json.corrupt-* backups', async () => {
    await seed()
    await setHistoryEncryption(true)
    const backup = join(RECORDINGS_DIR, 'index.json.corrupt-123')
    writeFileSync(backup, 'old')
    shredDataKey()
    expect((await resetLockedHistory()).ok).toBe(true)
    expect(existsSync(backup)).toBe(false)
    expect(existsSync(INDEX)).toBe(false)
    expect(audioCount()).toBe(0)
  })

  it('transient unwrap failure (key file present) -> locked-transient, reset refused without confirmDestroy', async () => {
    await seed()
    await setHistoryEncryption(true)
    const keyFile = join(testDir, 'data-vault.key')
    const good = readFileSync(keyFile, 'utf-8')
    shredDataKey() // drop cache + file
    writeFileSync(keyFile, 'garbage') // keychain temporarily cannot unwrap
    h.calls.length = 0
    expect(getHistoryEncryptionStatus()).toMatchObject({ locked: true, lockKind: 'transient' })
    expect(getEncryptionProgress().state).toBe('locked-transient')
    const res = await resetLockedHistory()
    expect(res).toMatchObject({ ok: false, needsConfirmDestroy: true })
    expect((await resetLockedHistory(false)).ok).toBe(false)
    expect(h.calls).not.toContain('shred-key')
    expect(existsSync(keyFile)).toBe(true)
    expect(audioCount()).toBe(1)
    // keychain unlocks again: Try again works, nothing was lost
    writeFileSync(keyFile, good)
    expect(getHistoryEncryptionStatus().locked).toBe(false)
    expect(getRecordings()).toHaveLength(1)
  })

  it('transient lock + confirmDestroy:true -> shreds and wipes', async () => {
    await seed()
    await setHistoryEncryption(true)
    const keyFile = join(testDir, 'data-vault.key')
    shredDataKey()
    writeFileSync(keyFile, 'garbage')
    h.calls.length = 0
    expect((await resetLockedHistory(true)).ok).toBe(true)
    expect(h.calls[0]).toBe('shred-key')
    expect(existsSync(keyFile)).toBe(false)
    expect(audioCount()).toBe(0)
  })

  it('missing key file + sealed data -> unrecoverable lock, reset allowed without confirmDestroy', async () => {
    await seed()
    await setHistoryEncryption(true)
    shredDataKey()
    expect(getHistoryEncryptionStatus()).toMatchObject({ locked: true, lockKind: 'unrecoverable' })
    expect(getEncryptionProgress().state).toBe('locked')
    expect((await resetLockedHistory()).ok).toBe(true)
  })

  it('erase deletes index.json.corrupt-* (encrypted and plain paths)', async () => {
    await seed()
    const b1 = join(RECORDINGS_DIR, 'index.json.corrupt-1')
    writeFileSync(b1, 'plaintext history')
    await deleteAllRecordings()
    expect(existsSync(b1)).toBe(false)
    await seed()
    await setHistoryEncryption(true)
    const b2 = join(RECORDINGS_DIR, 'index.json.corrupt-2')
    writeFileSync(b2, 'plaintext history')
    await deleteAllRecordings()
    expect(existsSync(b2)).toBe(false)
  })

  it('erase and locked reset delete index.json.corrupt-*.sealed.json backups too', async () => {
    await seed()
    const s1 = join(RECORDINGS_DIR, 'index.json.corrupt-5.sealed.json')
    writeFileSync(s1, '{"sealed":true}')
    await deleteAllRecordings()
    expect(existsSync(s1)).toBe(false)
    await seed()
    await setHistoryEncryption(true)
    const s2 = join(RECORDINGS_DIR, 'index.json.corrupt-6.sealed.json')
    writeFileSync(s2, '{"sealed":true}')
    await deleteAllRecordings()
    expect(existsSync(s2)).toBe(false)
  })

  it('erase leaves unrelated files alone while removing sealed corrupt backups', async () => {
    await seed()
    await setHistoryEncryption(true)
    const sealed = join(RECORDINGS_DIR, 'index.json.corrupt-7.sealed.json')
    const keep = ['notes.txt', 'index.json.bak', 'my.index.json.corrupt-7.sealed.json', 'index.json.corrupt-x.sealed.json']
    writeFileSync(sealed, '{"sealed":true}')
    for (const k of keep) writeFileSync(join(RECORDINGS_DIR, k), 'user file')
    const rep = await deleteAllRecordings()
    expect(rep.undeleted).toBe(0)
    expect(existsSync(sealed)).toBe(false)
    for (const k of keep) expect(existsSync(join(RECORDINGS_DIR, k))).toBe(true)
  })

  it('a sealed corrupt backup that cannot be unlinked does not fail the shred (listed as orphan)', async () => {
    await seed()
    await setHistoryEncryption(true)
    const name = 'index.json.corrupt-8.sealed.json'
    writeFileSync(join(RECORDINGS_DIR, name), '{"sealed":true}')
    h.stuck = name
    const rep = await deleteAllRecordings()
    expect(rep.undeleted).toBe(1)
    expect(existsSync(join(testDir, 'data-vault.key'))).toBe(false)
    expect(existsSync(join(RECORDINGS_DIR, name))).toBe(true)
    h.stuck = null
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(join(RECORDINGS_DIR, name))).toBe(false)
  })

  it('non-erase paths keep index.json.corrupt-* (save, delete one, encryption toggle)', async () => {
    await seed()
    const b = join(RECORDINGS_DIR, 'index.json.corrupt-9')
    writeFileSync(b, 'old')
    await seed()
    await setHistoryEncryption(true)
    await setHistoryEncryption(false)
    // D1: encryption ON seals the plaintext backup in place (<name>.sealed.json); either way it is kept
    expect(existsSync(b) || existsSync(`${b}.sealed.json`)).toBe(true)
  })

  it('status while migrating answers from cached counters (no index read needed)', async () => {
    await seed()
    await setHistoryEncryption(true)
    const p = migrateAudio('encrypt')
    const mid = getEncryptionProgress()
    expect(['migrating', 'on']).toContain(mid.state)
    await p
    expect(getEncryptionProgress()).toEqual({ state: 'on', done: 1, total: 1 })
  })

  async function seedTwo(): Promise<string[]> {
    await seed()
    await new Promise((r) => setTimeout(r, 1100))
    await seed()
    return readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('.webm'))
  }
  const ORPHANS = join(RECORDINGS_DIR, 'shredded-orphans.json')

  it('erase with one undeletable sealed audio succeeds with a warning; new key mints; orphan swept at startup', async () => {
    const files = await seedTwo()
    expect(files).toHaveLength(2)
    await setHistoryEncryption(true)
    await migrateAudio('encrypt')
    h.stuck = files[0]
    const rep = await deleteAllRecordings()
    expect(rep).toEqual({ undeleted: 1 })
    expect(readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('.webm'))).toEqual([files[0]])
    expect(JSON.parse(readFileSync(ORPHANS, 'utf-8')).files).toEqual([files[0]])
    // The orphan is sealed under the destroyed key: it must not block a new key.
    expect(await setHistoryEncryption(true)).toEqual({ ok: true })
    await seed()
    expect(getRecordings()).toHaveLength(1)
    // Still stuck at the next start: stays listed.
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 1 })
    // Released: swept and dropped from the list.
    h.stuck = null
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(join(RECORDINGS_DIR, files[0]))).toBe(false)
    expect(existsSync(ORPHANS)).toBe(false)
    expect(getRecordings()).toHaveLength(1) // the new history is untouched
  })

  it('isValidOrphanName accepts exactly index.json.corrupt-N backups (plain basename)', () => {
    for (const ok of ['index.json.corrupt-123', 'index.json.corrupt-123.sealed.json', 'index.json.corrupt-123.json', 'index.json.corrupt-123.sealed']) {
      expect(isValidOrphanName(ok)).toBe(true)
    }
    for (const bad of ['index.json.corrupt-', 'index.json.corrupt-abc', 'index.json.corrupt-1/x', '../index.json.corrupt-1', 'index.json.corrupt-1:s', 'index.json.corrupt-1..json', 'x.index.json.corrupt-1']) {
      expect(isValidOrphanName(bad)).toBe(false)
    }
  })

  it('isValidOrphanName also accepts current-format corrupt/filtered backups and their sealed copies', () => {
    for (const ok of ['index.corrupt-123.json', 'index.corrupt-123.json.sealed.json', 'index.filtered-9.json', 'index.filtered-9.json.sealed.json']) {
      expect(isValidOrphanName(ok)).toBe(true)
    }
    for (const bad of ['index.corrupt-.json', 'index.corrupt-1', 'index.filtered-x.json', 'index.corrupt-1.json.sealed.json.tmp.x', 'index.other-1.json']) {
      expect(isValidOrphanName(bad)).toBe(false)
    }
  })

  it('erase removes current-format plaintext and sealed index backups, never look-alikes', async () => {
    await seed()
    await setHistoryEncryption(true)
    const backups = ['index.corrupt-5.json', 'index.corrupt-6.json.sealed.json', 'index.filtered-7.json', 'index.filtered-8.json.sealed.json']
    for (const n of backups) writeFileSync(join(RECORDINGS_DIR, n), 'x')
    writeFileSync(join(RECORDINGS_DIR, 'index.other-1.json'), 'keep')
    await deleteAllRecordings()
    const left = readdirSync(RECORDINGS_DIR)
    for (const n of backups) expect(left).not.toContain(n)
    expect(left).toContain('index.other-1.json')
  })

  it('startup sweep deletes a stuck index.json.corrupt-* backup listed as orphan', () => {
    mkdirSync(RECORDINGS_DIR, { recursive: true })
    const names = ['index.json.corrupt-111', 'index.json.corrupt-222.sealed.json']
    for (const n of names) writeFileSync(join(RECORDINGS_DIR, n), 'x')
    writeFileSync(ORPHANS, JSON.stringify({ files: names }))
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    for (const n of names) expect(existsSync(join(RECORDINGS_DIR, n))).toBe(false)
    expect(existsSync(ORPHANS)).toBe(false)
  })

  it('flag OFF but sealed audio remains: erase still shreds the key and deletes the sealed files', async () => {
    await seed()
    await setHistoryEncryption(true)
    await migrateAudio('encrypt')
    const recs = getRecordings()
    // Plain index + flag OFF, sealed audio left behind (e.g. failed decrypt migration).
    writeFileSync(INDEX, JSON.stringify({ recordings: recs }))
    setEncryptHistoryReader(() => false)
    expect(getHistoryEncryptionStatus().sealedOnDisk).toBe(false)
    const rep = await deleteAllRecordings()
    expect(rep).toEqual({ undeleted: 0 })
    expect(readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('.webm'))).toEqual([])
    expect(existsSync(join(testDir, 'data-vault.key'))).toBe(false)
  })

  it('erase deletes audio files that are not in the index too', async () => {
    await seed()
    await setHistoryEncryption(true)
    const stray = join(RECORDINGS_DIR, 'recording-stray.webm')
    writeFileSync(stray, 'x')
    await deleteAllRecordings()
    expect(existsSync(stray)).toBe(false)
  })

  it('reset with one undeletable sealed audio succeeds with a warning and encryption can be turned ON again', async () => {
    const files = await seedTwo()
    await setHistoryEncryption(true)
    await migrateAudio('encrypt')
    shredDataKey() // key lost
    h.stuck = files[1]
    const rep = await resetLockedHistory()
    expect(rep).toEqual({ ok: true, undeleted: 1 })
    expect(loadSettings().encryptHistory).toBe(false)
    expect(await setHistoryEncryption(true)).toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 1100)) // distinct second: no name reuse
    await seed()
    expect(getRecordings()).toHaveLength(1)
    h.stuck = null
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(join(RECORDINGS_DIR, files[1]))).toBe(false)
  })

  it('isValidOrphanName accepts only plain .webm/.tmp/index.json basenames', () => {
    for (const ok of ['recording-1.webm', 'recording-1.webm.tmp', 'x.tmp', 'index.json']) {
      expect(isValidOrphanName(ok)).toBe(true)
    }
    const bad = ['../x.webm', '..\\x.webm', 'a/b.webm', 'a\\b.webm', '/etc/passwd.webm', 'C:\\x.webm', 'C:x.webm', 'rec.webm:stream.webm', '..', '', 'notes.txt', 'index.json.corrupt-x', 'data-vault.key', 42, null]
    for (const b of bad) expect(isValidOrphanName(b)).toBe(false)
  })

  it('sweep ignores traversal / absolute / nested entries and deletes nothing outside the folder', async () => {
    await seed()
    const outside = join(testDir, 'victim.webm')
    writeFileSync(outside, 'keep')
    writeFileSync(
      ORPHANS,
      JSON.stringify({ files: ['../victim.webm', outside, 'a/b.webm', '..\\victim.webm', 'victim.webm'] })
    )
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(outside)).toBe(true)
    expect(getRecordings()).toHaveLength(1)
  })

  it('sweep never deletes a file the current index references', async () => {
    await seed()
    const live = readdirSync(RECORDINGS_DIR).find((f) => f.endsWith('.webm'))!
    writeFileSync(ORPHANS, JSON.stringify({ files: [live, 'recording-gone.webm'] }))
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(join(RECORDINGS_DIR, live))).toBe(true)
    expect(getRecordings()).toHaveLength(1)
    expect(existsSync(ORPHANS)).toBe(false)
  })

  it('saveRecording forgets an orphan entry for the name it writes (clock rolled back)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5))
      await seed()
      const written = readdirSync(RECORDINGS_DIR).find((f) => f.endsWith('.webm'))!
      // File still on disk: a same-second save picks a -2 name (never overwrites), list untouched.
      writeFileSync(ORPHANS, JSON.stringify({ files: [written, 'other.webm'] }))
      vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5)) // same second again
      await seed()
      expect(readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('-2.webm'))).toHaveLength(1)
      expect(JSON.parse(readFileSync(ORPHANS, 'utf-8')).files).toEqual([written, 'other.webm'])
      // Listed name no longer on disk: the save reuses it and forgets the stale entry.
      unlinkSync(join(RECORDINGS_DIR, written))
      vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5))
      await seed()
    } finally {
      vi.useRealTimers()
    }
    expect(JSON.parse(readFileSync(ORPHANS, 'utf-8')).files).toEqual(['other.webm'])
  })

  it('writing index.json removes it from the orphan list; sweep keeps a healthy index', async () => {
    await seed()
    writeFileSync(ORPHANS, JSON.stringify({ files: ['index.json', 'z.webm'] }))
    await seed() // writes index.json via writeIndexFile
    expect(JSON.parse(readFileSync(ORPHANS, 'utf-8')).files).toEqual(['z.webm'])
    writeFileSync(ORPHANS, JSON.stringify({ files: ['index.json'] }))
    expect(sweepShreddedOrphans()).toEqual({ undeleted: 0 })
    expect(existsSync(INDEX)).toBe(true)
    expect(getRecordings().length).toBeGreaterThan(0)
  })
})
