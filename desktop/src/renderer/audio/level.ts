/** Speech on a usual microphone lies between these, in dBFS. */
const QUIET = -60
const LOUD = -18

/** How loud a piece of sound is: 0 = silence, 1 = loud speech. */
export function loudness(samples: Float32Array): number {
  let sum = 0
  for (const v of samples) sum += v * v
  const db = samples.length ? 10 * Math.log10(sum / samples.length) : -Infinity
  return Math.min(1, Math.max(0, (db - QUIET) / (LOUD - QUIET)))
}

const EVERY_MS = 100

/** Reports the loudness of an open stream ten times a second. It never opens a device, and a failure only leaves the bars flat. */
export function watchLevel(stream: MediaStream, report: (level: number) => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  let context: AudioContext | undefined
  try {
    // No sink: nothing is played, so the speakers are not opened either.
    context = new AudioContext({ sinkId: { type: 'none' } } as unknown as AudioContextOptions)
    const analyser = context.createAnalyser()
    analyser.fftSize = 2048
    context.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      report(loudness(samples))
    }, EVERY_MS)
  } catch (err) {
    console.warn('[Whisperio] No sound level on the bar:', err)
  }
  return () => {
    clearInterval(timer)
    context?.close().catch(() => {})
  }
}
