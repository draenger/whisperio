/**
 * Live transcription of one dictation: records the shared microphone stream in
 * standalone chunks, transcribes them one after another and hands each text out
 * as soon as it is ready. The caller keeps its own full-length recorder.
 */
import { createSegmenter, levelDbfs } from './liveSegmenter'

const TICK_MS = 100

export interface LiveSessionDeps {
  stream: MediaStream
  mimeType: string
  transcribe: (clip: ArrayBuffer) => Promise<string>
  /** Text of a finished chunk, in speaking order. Not called after finish()/cancel(). */
  onChunk: (text: string) => Promise<void> | void
  /** Level reader; injected in tests. Defaults to a WebAudio analyser. */
  createMeter?: (stream: MediaStream) => { read: () => number; close: () => void }
}

export interface LiveResult {
  /** Text of the last chunk (not passed to onChunk). */
  last: string
  /** Everything transcribed in this session, for the history entry. */
  all: string
  /** Set when any chunk could not be transcribed. */
  error: Error | null
}

export interface LiveSession {
  finish(): Promise<LiveResult>
  /** Throw away whatever has not been delivered yet. */
  cancel(): void
}

function analyserMeter(stream: MediaStream): { read: () => number; close: () => void } {
  const ctx = new AudioContext()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  ctx.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  return {
    read: () => {
      analyser.getFloatTimeDomainData(samples)
      return levelDbfs(samples)
    },
    close: () => void ctx.close().catch(() => {})
  }
}

export function startLiveSession(deps: LiveSessionDeps): LiveSession {
  const meter = (deps.createMeter ?? analyserMeter)(deps.stream)
  const segmenter = createSegmenter()
  const texts: string[] = []
  let error: Error | null = null
  let cancelled = false
  let queue: Promise<void> = Promise.resolve()

  function startRecorder(): { stop: () => Promise<Blob> } {
    const parts: Blob[] = []
    const recorder = new MediaRecorder(deps.stream, { mimeType: deps.mimeType })
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) parts.push(e.data)
    }
    recorder.start()
    return {
      stop: () =>
        new Promise<Blob>((resolve) => {
          const done = (): void => resolve(new Blob(parts, { type: recorder.mimeType }))
          if (recorder.state === 'inactive') return done()
          const timeout = setTimeout(done, 5000)
          recorder.onstop = () => {
            clearTimeout(timeout)
            done()
          }
          recorder.stop()
        })
    }
  }

  async function textOf(clip: Promise<Blob>): Promise<string> {
    try {
      const text = (await deps.transcribe(await (await clip).arrayBuffer()))?.trim() ?? ''
      if (text) texts.push(text)
      return text
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err))
      console.error('[Whisperio] live chunk transcription failed:', error.message)
      return ''
    }
  }

  let current = startRecorder()
  let lastTick = Date.now()
  const timer = setInterval(() => {
    const now = Date.now()
    const cut = segmenter.push(meter.read(), now - lastTick)
    lastTick = now
    if (!cut) return
    const finished = current
    current = startRecorder() // start first, so no audio falls between the chunks
    const clip = finished.stop()
    if (!cut.speech) return
    queue = queue.then(async () => {
      if (cancelled) return
      const text = await textOf(clip)
      if (text && !cancelled) await deps.onChunk(text)
    }).catch((err) => console.error('[Whisperio] live chunk delivery failed:', err))
  }, TICK_MS)

  function release(): void {
    clearInterval(timer)
    meter.close()
  }

  return {
    async finish() {
      const speech = segmenter.hasSpeech()
      release()
      const clip = current.stop()
      await queue
      const last = speech && !cancelled ? await textOf(clip) : ''
      return { last, all: texts.join(' '), error }
    },
    cancel() {
      cancelled = true
      release()
      void current.stop()
    }
  }
}
