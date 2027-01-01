import { app, safeStorage } from 'electron'
import { existsSync, readdirSync, readFileSync, renameSync } from 'fs'
import { join } from 'path'
import { MAX_PAGE } from '../shared/notepad'
import { daysIn, isWeek } from '../shared/week'
import { atomicWriteFileSync } from './audioVault'
import { isDataVaultAvailable } from './dataVault'
import { historyIsSealed } from './recordingStore'
import { decryptWithKeyAad, encryptWithKeyAad, generateDataKey, type SecretEnvelope } from './secretCrypto'
import { pinForWipe, releasePin, secureDeleteFile } from './secureDelete'

/**
 * The notepad: one page a day, written by the user. In its own file, because it is not a recording: no deletion of
 * recordings touches it, and an older version of the app that does not know it leaves it alone.
 *
 * It is encrypted when the history is. The key is new with every save and lies in the same file, wrapped by the
 * system's secure storage. So "Delete All", which destroys the key of the history, cannot make the notes unreadable.
 */

interface Pages { [day: string]: { text: string; at: number } }

const AAD = 'whisperio/notepad/v1'
const NAME = 'notepad.json'
/** The file itself, and the ones that could not be opened and were put aside. */
const OWN_RE = /^notepad\.(json|unreadable-\d+\.json)$/
/** What a crash may leave of a save. */
const LEFTOVER_RE = /^notepad\.(json|unreadable-\d+\.json)(\.wipe)?\.tmp$/

const folder = (): string => app.getPath('userData')
const file = (): string => join(folder(), NAME)
const own = (re: RegExp): string[] => readdirSync(folder()).filter((name) => re.test(name)).map((name) => join(folder(), name))

function seal(text: string): string {
  if (!isDataVaultAvailable().ok) throw new Error('Secure storage is not available')
  const key = generateDataKey()
  return JSON.stringify({ key: safeStorage.encryptString(key.toString('base64')).toString('base64'), sealed: encryptWithKeyAad(key, text, AAD, 'notepad') })
}

function sealedIn(raw: string): { key: string; sealed: SecretEnvelope } | null {
  try {
    const parsed = JSON.parse(raw) as { key?: unknown; sealed?: unknown } | null
    return typeof parsed?.key === 'string' && parsed.sealed ? (parsed as { key: string; sealed: SecretEnvelope }) : null
  } catch {
    return null
  }
}

function open({ key, sealed }: { key: string; sealed: SecretEnvelope }): string {
  return decryptWithKeyAad(Buffer.from(safeStorage.decryptString(Buffer.from(key, 'base64')), 'base64'), sealed, AAD)
}

/** Replaces a file at once. `wipe`: what was there could be read by anybody, and must not stay on the disk: a line that was
 * deleted, or what was written before the encryption was switched on. */
function replace(path: string, text: string, wipe: boolean): void {
  const pin = wipe ? pinForWipe(path) : null
  try {
    atomicWriteFileSync(path, `${path}.tmp`, Buffer.from(text, 'utf8'))
  } finally {
    releasePin(pin)
  }
}

/** When nobody can say whether the history is encrypted, the notes are. */
function mustSeal(): boolean {
  try { return historyIsSealed() } catch { return true }
}

/** Throws when there is a file that cannot be read: it must not pass for an empty notepad and be written over. */
function load(): { pages: Pages; sealed: boolean } {
  let raw: string
  try {
    raw = readFileSync(file(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { pages: {}, sealed: false }
    throw new Error('The notepad could not be read')
  }
  try {
    const box = sealedIn(raw)
    const { pages } = JSON.parse(box ? open(box) : raw) as { pages: Pages }
    if (!pages || typeof pages !== 'object' || Array.isArray(pages)) throw new Error()
    return { pages, sealed: box !== null }
  } catch {
    throw new Error('The notepad could not be read') // never the parser's message: it may quote the text
  }
}

const isDay = (day: unknown): day is string => daysIn(day) !== null && !isWeek(day as string)
const textOf = (pages: Pages, day: string): string => {
  const page = Object.prototype.hasOwnProperty.call(pages, day) ? pages[day] : undefined
  return typeof page?.text === 'string' ? page.text : ''
}

export function readPage(day: unknown): string {
  if (!isDay(day)) throw new Error('Not a day')
  return textOf(load().pages, day)
}

/** The days with something written. */
export const pageDays = (): string[] => Object.keys(load().pages)

/** `base` is the text that was changed. 'changed', and nothing is stored, when another window has changed it too. */
export function writePage(day: unknown, text: unknown, base: unknown): 'saved' | 'changed' {
  if (!isDay(day) || typeof text !== 'string' || typeof base !== 'string' || text.length > MAX_PAGE) throw new Error('Not a page')
  const { pages, sealed } = load()
  const stored = textOf(pages, day)
  if (stored === text) return 'saved'
  if (stored !== base) return 'changed'
  // While the encryption is being switched the history may not be done yet: what is encrypted already never becomes readable here.
  const sealing = sealed || mustSeal()
  const next = { ...pages, [day]: { text, at: Date.now() } }
  if (!text) delete (next as Pages)[day]
  const content = JSON.stringify({ pages: next })
  replace(file(), sealing ? seal(content) : content, !sealed)
  return 'saved'
}

export function deletePage(day: unknown): void {
  if (isDay(day)) writePage(day, '', readPage(day))
}

/** Everything that was ever written there. Throws when something is left. */
export function eraseNotepad(): void {
  const left = [...own(OWN_RE), ...own(LEFTOVER_RE)].filter((path) => secureDeleteFile(path) === 'failed')
  if (left.length > 0) throw new Error('The notepad could not be deleted')
}

/** For a file that cannot be opened any more. It is kept, in case the key comes back. */
export function startNewNotepad(): void {
  try {
    load()
  } catch {
    renameSync(file(), join(folder(), `notepad.unreadable-${Date.now()}.json`))
  }
}

/** Encrypts the notepad, or takes the encryption away, so that it is like the history. False when something is left readable. */
export function sealNotepad(sealing = mustSeal()): boolean {
  let done = true
  for (const path of own(LEFTOVER_RE)) if (secureDeleteFile(path) === 'failed') done = false
  for (const path of own(OWN_RE)) {
    try {
      const raw = readFileSync(path, 'utf8')
      const box = sealedIn(raw)
      if (sealing && !box) replace(path, seal(raw), true)
      if (!sealing && box) replace(path, open(box), false)
    } catch {
      // One whose key is gone stays as it is.
      if (sealing && existsSync(path)) done = false
      console.error('[Whisperio] The notepad could not be changed to match the encryption of the history.')
    }
  }
  return done
}
