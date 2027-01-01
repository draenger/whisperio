import { mimeOf, soundKind } from '../../shared/soundFile'

/**
 * Resolve the real audio MIME type for multipart STT uploads. Magic bytes win
 * over the filename (a WAV converted for whisper.cpp can still reach a cloud
 * fallback under a stale name); the extension is the fallback; default webm.
 */
export function sniffAudioMime(buf?: Buffer | Uint8Array | null): string | null {
  const kind = soundKind(buf)
  return kind && mimeOf(kind)
}

const EXT_MIME: Record<string, string> = {
  wav: 'audio/wav',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  flac: 'audio/flac'
}

export function audioMimeFromFilename(name: string, buf?: Buffer | Uint8Array | null): string {
  const sniffed = sniffAudioMime(buf)
  if (sniffed) return sniffed
  const ext = /\.([A-Za-z0-9]+)$/.exec(name || '')?.[1]?.toLowerCase()
  return (ext && EXT_MIME[ext]) || 'audio/webm'
}
