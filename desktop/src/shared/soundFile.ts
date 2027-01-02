/** What a sound file is, read from its first bytes. Its name can say anything. */

export const MAX_SOUND_FILE = 25 * 1024 * 1024
/**
 * A local model needs the sound unpacked, and that takes about 50 MB of memory for a minute: half a megabyte can hold
 * hours. A length that cannot be read counts as too long.
 */
const MAX_UNPACKED_SECONDS = 3600
export const canUnpack = (rec: { fromFile?: true; duration: number } | null | undefined): boolean =>
  !rec?.fromFile || (rec.duration > 0 && rec.duration <= MAX_UNPACKED_SECONDS)
/** For the dialog, and the first check. An .opus file is an Ogg file with another name. */
export const SOUND_ENDINGS = ['.mp3', '.m4a', '.wav', '.ogg', '.opus'] as const

const MIMES = { wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', flac: 'audio/flac', mp3: 'audio/mpeg', m4a: 'audio/mp4' } as const
export type SoundKind = keyof typeof MIMES
export const mimeOf = (kind: SoundKind): string => MIMES[kind]

export function soundKind(bytes?: Uint8Array | null): SoundKind | null {
  if (!bytes || bytes.length < 4) return null
  const text = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'wav'
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm'
  if (text(0, 4) === 'OggS') return 'ogg'
  if (text(0, 4) === 'fLaC') return 'flac'
  if (text(0, 3) === 'ID3') return 'mp3'
  if (bytes.length >= 12 && text(4, 8) === 'ftyp') return 'm4a'
  // An MP3 without a title starts with its first frame, and says there that it is layer 3.
  if (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2) return 'mp3'
  return null
}

/** Some providers go by the ending, and every recording here ends in .webm, also the copy of somebody's MP3. */
export function nameByContent(filename: string, bytes: Uint8Array): string {
  const kind = soundKind(bytes)
  return kind && kind !== 'webm' ? `${filename.replace(/\.[A-Za-z0-9]+$/, '')}.${kind}` : filename
}

export const WRONG_KIND = 'Whisperio can transcribe mp3, m4a, wav and ogg files. Save the sound as one of these first.'
export const WRONG_INSIDE = 'This is not an mp3, m4a, wav or ogg file, although its name says so. Open it in the program it comes from, and save it as one of these.'
export const TOO_LARGE = 'This file is larger than 25 MB. Cut it into parts, or save it with a lower quality.'

/** Why this file cannot be transcribed, or null. */
export const refusedByName = (name: string, size: number): string | null =>
  !SOUND_ENDINGS.some((ending) => name.toLowerCase().endsWith(ending)) ? WRONG_KIND : size > MAX_SOUND_FILE ? TOO_LARGE : size === 0 ? 'This file is empty. Copy it again from where it came from.' : null
export const refusedByContent = (bytes: Uint8Array): string | null => {
  const kind = soundKind(bytes)
  return bytes.length > MAX_SOUND_FILE ? TOO_LARGE : !kind || kind === 'webm' || kind === 'flac' ? WRONG_INSIDE : null
}
