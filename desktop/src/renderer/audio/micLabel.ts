/** Name of the microphone behind an open track. It is only known once the recording runs. */
export function micLabel(track: MediaStreamTrack | undefined): string {
  let name = (track?.label ?? '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim()
  const id = track?.getSettings?.().deviceId
  if (id === 'default' || id === 'communications') {
    // Chromium puts the word "Default", in the system's language, before the real name.
    const real = name.match(/^[^-–—]+\s[-–—]\s(.+)$/)?.[1]
    name = real ?? (/^default$/i.test(name) ? 'Default microphone' : name)
  }
  return name
}
