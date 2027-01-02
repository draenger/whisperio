/** How long a sound file is, or 0 when nobody can tell. Only its beginning and end are read, not the sound. */
export function soundSeconds(bytes: ArrayBuffer, type: string): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }))
    const audio = new Audio()
    const done = (seconds: number): void => {
      clearTimeout(timer)
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0)
    }
    const timer = setTimeout(() => done(0), 5000)
    audio.onloadedmetadata = () => done(audio.duration)
    audio.onerror = () => done(0)
    audio.preload = 'metadata'
    audio.src = url
  })
}
