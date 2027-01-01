import { frameEnergiesDbfs } from './silenceGate'
import { FRAME_MS } from './silenceStop'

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
const BAR_SAMPLES = 2048
/** The most an analyser keeps, about 0.7 s: a covered window looks only once a second, and should miss little. */
const MOST_SAMPLES = 32_768

/** Reports the loudness of an open stream ten times a second. It never opens a device, and a failure only leaves the bars flat.
 * `heard` gets everything since the last time, in pieces of FRAME_MS, as dBFS. */
export function watchLevel(stream: MediaStream, report: (level: number) => void, heard?: (framesDb: number[]) => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  let context: AudioContext | undefined
  try {
    // No sink: nothing is played, so the speakers are not opened either.
    const ctx = context = new AudioContext({ sinkId: { type: 'none' } } as unknown as AudioContextOptions)
    const analyser = context.createAnalyser()
    analyser.fftSize = heard ? MOST_SAMPLES : BAR_SAMPLES
    context.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    let last = Date.now()
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      report(loudness(samples.subarray(-BAR_SAMPLES)))
      if (!heard) return
      const now = Date.now()
      const fresh = Math.min(samples.length, Math.round(((now - last) / 1000) * ctx.sampleRate))
      last = now
      if (fresh > 0) heard(frameEnergiesDbfs(samples.subarray(-fresh), Math.round((ctx.sampleRate * FRAME_MS) / 1000)))
    }, EVERY_MS)
  } catch (err) {
    console.warn('[Whisperio] No sound level on the bar:', err)
  }
  return () => {
    clearInterval(timer)
    context?.close().catch(() => {})
  }
}
