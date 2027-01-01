import { findPauses } from './speechPauses'

export interface PieceRecorder {
  /** Ends it and gives what it recorded. */
  stop: () => Promise<Blob>
}

/** Records a stream that is open already, next to the recorder of the whole dictation. */
export function recordPiece(stream: MediaStream, mimeType: string): PieceRecorder {
  const parts: Blob[] = []
  const recorder = new MediaRecorder(stream, { mimeType })
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })
  recorder.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data) }
  recorder.start()
  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop()
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 5000))])
      return new Blob(parts, { type: recorder.mimeType })
    }
  }
}

export interface LivePieces {
  /** The loudness of the sound since the last time (audio/level.ts). */
  heard: (framesDb: readonly number[]) => void
  /** No more pieces. Call it before the microphone is closed. */
  end: () => void
  /** What main has as text, and the audio that it does not have, both in the order in which they were spoken. */
  rest: () => Promise<{ said: string[]; owed: Blob[] }>
}

/**
 * Cuts a running dictation at its pauses and gives one piece after the other to `send`. A piece counts as said only when
 * `send` has given its text. After the first one that failed nothing more is sent, so that the text never has a hole: that
 * piece and everything after it is owed, and goes as one at the end.
 */
export function startLivePieces(record: () => PieceRecorder, send: (piece: Blob) => Promise<string>): LivePieces {
  const pauses = findPauses()
  const said: string[] = []
  const waiting: Promise<Blob>[] = []
  let current = record()
  let last: Promise<Blob> | null = null
  let failed = false
  /** Something was said after the failure, in the piece that is being recorded. */
  let saidSince = false
  let sending: Promise<void> | null = null

  const sendAll = async (): Promise<void> => {
    while (waiting.length > 0 && !last && !failed) {
      try {
        const text = (await send(await waiting[0])).trim()
        waiting.shift()
        if (text) said.push(text)
      } catch {
        failed = true // it is asked for again at the end, and only then is it an error
      }
    }
    sending = null
  }

  const end = (): void => { last ??= current.stop() }
  return {
    heard(framesDb) {
      if (last || !pauses.heard(framesDb)) return
      if (failed) {
        saidSince = true
        return
      }
      const done = current
      current = record() // before the other one stops, so that nothing falls between them
      waiting.push(done.stop())
      sending ??= sendAll()
    },
    end,
    async rest() {
      end()
      await sending
      const owed = [...waiting]
      if (saidSince || pauses.sound()) owed.push(last!)
      return { said, owed: await Promise.all(owed) }
    }
  }
}
