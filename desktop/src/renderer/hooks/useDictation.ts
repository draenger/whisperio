import { useRef, useCallback } from 'react'
import { isIndexUnavailable } from '../recordings/historyError'
import { analyzeSpeech, mixToMono, clampThresholdDbfs, shouldApplySilenceGate } from '../audio/silenceGate'
import { trimToWav } from '../audio/silenceTrim'
import { shouldUseTrimmed } from '../../shared/trimDecision'

import { planAudioFormats } from '../audio/formatPlan'
import { joinToWav, webmToWav } from '../audio/webmToWav'
import { recordPiece, startLivePieces, type LivePieces } from '../audio/livePieces'
import { micErrorMessage } from '../audio/micError'
import { micLabel } from '../audio/micLabel'
import { watchLevel } from '../audio/level'
import { watchForSilence } from '../audio/silenceStop'
import { StartGuard, decideAfterGetUserMediaFailure } from '../audio/startGuard'

/** Decode a recording and report whether it contains speech. Fails OPEN:
 * any decode problem returns true so the audio is sent as before. */
async function recordingHasSpeech(buffer: ArrayBuffer, thresholdDbfs?: number): Promise<boolean> {
  try {
    const ctx = new AudioContext({ sampleRate: 16000 })
    try {
      const decoded = await ctx.decodeAudioData(buffer.slice(0))
      const channels: Float32Array[] = []
      for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c))
      const result = analyzeSpeech(mixToMono(channels), decoded.sampleRate, { thresholdDbfs: clampThresholdDbfs(thresholdDbfs) })
      console.log(`[Whisperio] Silence gate: peak ${result.peakDbfs.toFixed(1)} dBFS, voiced ${Math.round(result.voicedMs)} ms`)
      return result.hasSpeech
    } finally {
      ctx.close().catch(() => {})
    }
  } catch (err) {
    console.warn('[Whisperio] Silence gate decode failed, sending anyway:', err)
    return true
  }
}
/** Decode a recording and, if >= 1 s of leading/trailing silence can be cut,
 * return the trimmed audio as 16 kHz mono WAV. Returns null when nothing is
 * worth trimming. Fails OPEN: any error returns null so the original is sent. */
async function trimmedWavOrNull(buffer: ArrayBuffer): Promise<ArrayBuffer | null> {
  try {
    const ctx = new AudioContext({ sampleRate: 16000 })
    try {
      const decoded = await ctx.decodeAudioData(buffer.slice(0))
      const channels: Float32Array[] = []
      for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c))
      return trimToWav(mixToMono(channels), decoded.sampleRate)
    } finally {
      ctx.close().catch(() => {})
    }
  } catch (err) {
    console.warn('[Whisperio] Silence trim failed, sending original:', err)
    return null
  }
}

type CaptureSource = 'input' | 'output' | 'conversation'

/** Plenty for speech. An hour is about 14 MB; at the usual rate it is 55 MB, and OpenAI takes at most 25. */
const CONVERSATION_BITS_PER_SECOND = 32_000

/** One open audio stream and everything recorded from it. */
interface Capture {
  source: CaptureSource
  stream: MediaStream
  recorder: MediaRecorder | null
  chunks: Blob[]
  startedAt: number
  pausedMs: number
  /** When the pause that is on began. */
  pausedAt: number | null
  stopLevel?: () => void
  /** Set while the text is pasted as the person speaks. */
  live?: LivePieces
}

interface UseDictationReturn {
  /** `live` = also give main one piece after the other while it goes on. */
  startRecording: (sessionId?: number, live?: boolean) => Promise<void>
  startOutputRecording: (sessionId?: number) => Promise<void>
  startConversation: (sessionId?: number) => Promise<void>
  stopAndTranscribe: (sessionId?: number) => Promise<void>
  cancelRecording: () => void
  /** Closes the microphone and keeps the recording in memory, until undoCancel or forgetRecording. */
  setAside: () => void
  undoCancel: (sessionId: number) => Promise<void>
  forgetRecording: () => void
  /** Pause or go on. What was said before a pause is handed over at once, also to the safety copy. */
  pauseRecording: (on: boolean) => void
}

/** Null when they cannot be read: recording goes on, and the main process decides that nothing is sent. */
const readSettings = (): Promise<Awaited<ReturnType<Window['api']['settings']['load']>> | null> =>
  window.api.settings.load().catch(() => null)

async function openMicrophone(source: CaptureSource, isCurrent: () => boolean): Promise<MediaStream | null> {
  // Honor the user's selected input device (Settings > Audio > Input
  // Device). Empty string means "System Default": omit the constraint.
  const settings = await readSettings()
  if (!isCurrent()) return null
  const baseConstraints: MediaTrackConstraints = {
    ...(source === 'input' ? { sampleRate: 16000 } : {}),
    echoCancellation: true,
    noiseSuppression: true
  }
  const usedSpecificDevice = !!settings?.inputDeviceId
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: usedSpecificDevice
        ? { ...baseConstraints, deviceId: { exact: settings?.inputDeviceId } }
        : baseConstraints
    })
  } catch (err) {
    if (decideAfterGetUserMediaFailure(err, usedSpecificDevice) !== 'retry-default') throw err
    console.warn('[Whisperio] Selected input device unavailable, falling back to system default:', err)
    if (!isCurrent()) return null
    return navigator.mediaDevices.getUserMedia({ audio: baseConstraints })
  }
}

/** System audio (loopback); main's setDisplayMediaRequestHandler picks the source. */
function openSystemAudio(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({ audio: true, video: false } as MediaStreamConstraints)
}

/** Stops the recorder and resolves with the whole clip. Never loses it: a recorder that does not answer yields what it delivered so far. */
function finishRecorder(capture: Capture): Promise<Blob> {
  const { recorder, chunks } = capture
  const clip = (): Blob => new Blob(chunks, { type: recorder?.mimeType })
  if (!recorder || recorder.state === 'inactive') return Promise.resolve(clip())
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      console.error('[Whisperio] recorder.onstop timed out after 5s')
      resolve(clip())
    }, 5000)
    recorder.onstop = () => {
      clearTimeout(timeout)
      resolve(clip())
    }
    recorder.stop()
  })
}

/** One piece of a dictation that goes on. Main gives its text, or throws when it did not take it. */
async function sendPiece(piece: Blob, sessionId: number): Promise<string> {
  const audio = await piece.arrayBuffer()
  const settings = await readSettings()
  const { needsWav } = planAudioFormats(settings?.providerChain, settings?.experimentalParakeet === true)
  return window.api.dictation.sendPiece!(sessionId, audio, needsWav ? await webmToWav(audio) : null)
}

const secondsOf = (capture: Capture): number => ((capture.pausedAt ?? Date.now()) - capture.startedAt - capture.pausedMs) / 1000

/** The recording stays "Processing..." until the next start, which offers to transcribe it again (main/recordingStore.ts). */
function reportStuck(): void {
  void window.api.dictation.reportError?.(
    'Recordings could not be updated',
    'The last recording may say "Processing..." there. After the next start of Whisperio you can transcribe it again.'
  )?.catch(() => {})
}

/**
 * The only code in the app that opens an audio stream, and it holds at most one. Which window runs it
 * and when is decided in the main process (dictation/hotkeyManager.ts).
 */
export function useDictation(): UseDictationReturn {
  const captureRef = useRef<Capture | null>(null)
  const asideRef = useRef<{ capture: Capture; seconds: number; finished: Promise<Blob> } | null>(null)
  const startGuardRef = useRef(new StartGuard())
  const openingRef = useRef<Promise<void>>(Promise.resolve())

  /** Close the stream. Safe to call at any time. */
  const release = useCallback(() => {
    const capture = captureRef.current
    if (!capture) return
    captureRef.current = null
    capture.live?.end()
    capture.stopLevel?.()
    capture.stream.getTracks().forEach((t) => t.stop())
    window.api.dictation.reportMicLive?.(false)
  }, [])

  /** Close the stream and forget what was recorded. */
  const discard = useCallback(() => {
    const recorder = captureRef.current?.recorder
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null
      try { recorder.stop() } catch { /* already stopped */ }
    }
    release()
  }, [release])

  const start = useCallback(async (source: CaptureSource, sessionId?: number, live = false) => {
    // Supersede any earlier in-flight start and release a stream/recorder left
    // from a previous session so a second press never leaks the first mic.
    const token = startGuardRef.current.begin()
    const isCurrent = (): boolean => startGuardRef.current.isCurrent(token)
    asideRef.current = null
    discard()
    // Main is waiting in 'recording'; on a failed start reset it to idle FIRST
    // (tagged with this session so a later session is never reset), then tell
    // the user via the error toast.
    const failStart = async (message: string): Promise<void> => {
      release()
      try { await window.api.dictation.sendResult('', sessionId) } catch { /* best effort */ }
      const title = source === 'output' ? 'System audio unavailable' : 'Microphone unavailable'
      try { await window.api.dictation.reportError?.(title, message) } catch { /* best effort */ }
    }
    try {
      if (source !== 'output' && !navigator.mediaDevices?.getUserMedia) {
        await failStart('Audio capture is not available.')
        return
      }
      // One request at a time: a start that was cancelled while the system was still
      // opening the device must give it back before the next one asks for it.
      const opening = openingRef.current.then(async () => {
        if (!isCurrent()) return null
        const opened = await (source === 'output' ? openSystemAudio() : openMicrophone(source, isCurrent))
        if (isCurrent()) return opened
        opened?.getTracks().forEach((t) => t.stop())
        return null
      })
      openingRef.current = opening.then(() => {}, () => {})
      const stream = await opening
      if (!stream) return
      if (!isCurrent()) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      // Owned from the first moment, so any failure below still closes it.
      const chunks: Blob[] = []
      const capture: Capture = { source, stream, recorder: null, chunks, startedAt: Date.now(), pausedMs: 0, pausedAt: null }
      captureRef.current = capture
      window.api.dictation.reportMicLive?.(true, source === 'output' ? undefined : micLabel(stream.getAudioTracks()[0]))
      if (source === 'output') {
        // We only need the audio tracks — drop any video tracks
        stream.getVideoTracks().forEach((t) => t.stop())
        if (stream.getAudioTracks().length === 0) {
          await failStart('No system audio track was available.')
          return
        }
      }

      // The device was unplugged: end the recording and keep it, as if Stop was pressed.
      stream.getAudioTracks()[0]?.addEventListener?.('ended', () => {
        if (captureRef.current === capture) window.api.dictation.requestStop?.()
      })

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm'
      const recorder = new MediaRecorder(source === 'output' ? new MediaStream(stream.getAudioTracks()) : stream, {
        mimeType,
        ...(source === 'conversation' ? { audioBitsPerSecond: CONVERSATION_BITS_PER_SECOND } : {})
      })
      capture.recorder = recorder
      // Every piece also goes to disk at once, in order, so a crash or quit cannot lose it.
      let writing: Promise<unknown> = Promise.resolve()
      recorder.ondataavailable = (e) => {
        if (e.data.size === 0) return
        chunks.push(e.data)
        if (sessionId === undefined) return
        writing = writing
          .then(() => e.data.arrayBuffer())
          .then((piece) => window.api.dictation.appendDraft(sessionId, piece))
          .catch(() => { /* the recording in memory is still complete */ })
      }
      recorder.onerror = (e) => {
        console.error('[Whisperio] MediaRecorder error:', e)
      }
      recorder.start(250)
      if (live && sessionId !== undefined) capture.live = startLivePieces(() => recordPiece(stream, mimeType), (piece) => sendPiece(piece, sessionId))
      // Only for what the person says themselves. A conversation has long pauses, and so has a film.
      let silence: ((framesDb: number[]) => void) | null = null
      if (source === 'input') {
        void readSettings().then((settings) => {
          const seconds = settings?.stopAfterSilence ?? 0
          if (seconds > 0) {
            silence = watchForSilence(
              seconds,
              () => { if (captureRef.current === capture) window.api.dictation.requestStop?.('silence') },
              (left) => { if (captureRef.current === capture) window.api.dictation.reportSilence?.(left) }
            )
          }
        })
      }
      capture.stopLevel = watchLevel(recorder.stream, (level) => window.api.dictation.reportLevel?.(level), source === 'input' ? (frames) => {
        silence?.(frames)
        capture.live?.heard(frames)
      } : undefined)
    } catch (err) {
      console.error('[Whisperio] Failed to start recording:', err)
      if (isCurrent()) {
        await failStart(source === 'output' ? (err instanceof Error ? err.message : String(err)) : micErrorMessage(err))
      }
    }
  }, [discard, release])

  const startRecording = useCallback((sessionId?: number, live?: boolean) => start('input', sessionId, live), [start])
  const startOutputRecording = useCallback((sessionId?: number) => start('output', sessionId), [start])
  const startConversation = useCallback((sessionId?: number) => start('conversation', sessionId), [start])

  const stopAndTranscribe = useCallback(async (sessionId?: number, undone = false) => {
    // A start still awaiting getUserMedia must not begin recording after this.
    startGuardRef.current.invalidate()
    // Hoisted so the catch can mark a saved recording as failed instead of
    // leaving it stuck on 'pending' (rendered forever as "Processing...").
    let savedRecordingId: string | null = null
    /** Main has the text of these pieces already, and pastes it. */
    let said: string[] = []
    try {
      const aside = undone ? asideRef.current : null
      asideRef.current = null
      const capture = undone ? aside?.capture : captureRef.current
      if (!capture) {
        console.warn('[Whisperio] No active recorder — sending empty result to reset state')
        await window.api.dictation.sendResult('', sessionId, 'empty')
        return
      }

      const seconds = aside?.seconds ?? secondsOf(capture)
      const durationSec = Math.round(seconds)
      const finished = aside?.finished ?? finishRecorder(capture)
      if (!aside) release()
      const audioBlob = await finished
      console.log(`[Whisperio] Audio blob: ${audioBlob.size} bytes, type: ${audioBlob.type}`)

      if (audioBlob.size < 1000) {
        console.warn('[Whisperio] Audio too short, sending empty result')
        await window.api.dictation.sendResult('', sessionId, 'empty')
        return
      }

      if (capture.source === 'conversation') {
        // Main stores it, then transcribes in the background; nothing is pasted.
        const { saved, partKept } = await window.api.conversation.save(await audioBlob.arrayBuffer(), { duration: seconds, sessionId })
        if (!saved) {
          await window.api.dictation.reportError?.(
            'Conversation not saved',
            `It could not be written to disk, which may be full. ${partKept ? 'The first part was kept: free some space, and it will be in Recordings after the next start.' : 'Free some space before you record again.'}`
          )
        }
        await window.api.dictation.sendResult('', sessionId)
        return
      }

      const live = capture.live ? await capture.live.rest() : null
      if (live) said = live.said

      console.log('[Whisperio] Sending to transcription via IPC...')
      const arrayBuffer = await audioBlob.arrayBuffer()

      // Save recording to disk before transcription — gated on the
      // 'Save recordings to disk' setting; transcription still happens either way.
      // Unknown settings: nothing will be sent, so the recording must be kept.
      const settings = await readSettings()

      if (!settings || 'settingsUnknown' in settings || settings.saveRecordings) {
        try {
          const savedRecording = await window.api.recordings.save(
            arrayBuffer,
            { duration: durationSec, provider: settings?.providerChain?.[0] ?? settings?.sttProvider ?? 'unknown', sessionId }
          )
          savedRecordingId = savedRecording.id
          console.log(`[Whisperio] Recording saved: ${savedRecordingId}`)
        } catch (saveErr) {
          // Never log content: only whether the history index was unavailable.
          if (isIndexUnavailable(saveErr)) {
            console.error('[Whisperio] Recording not saved: history index unavailable (locked or damaged); continuing with transcription')
          } else {
            console.error('[Whisperio] Failed to save recording:', saveErr)
          }
          void window.api.dictation.reportError?.('Recording not saved', 'It could not be added to the history. The text will still be pasted. Check that the disk is not full.')?.catch(() => {})
        }
      }

      // Silence gate runs AFTER the save above so a misjudged clip is never lost;
      // it only skips the upload/transcription. Opt-in, and only acts when the clip is
      // saved (otherwise a drop would lose the audio). Fails open on decode errors.
      if (
        settings && said.length === 0 &&
        shouldApplySilenceGate(settings.silenceGate, savedRecordingId !== null && savedRecordingId !== undefined) &&
        !(await recordingHasSpeech(arrayBuffer, settings.silenceGateThresholdDbfs))
      ) {
        console.warn('[Whisperio] Recording is silent — skipping transcription')
        if (savedRecordingId) {
          try {
            await window.api.recordings.update(savedRecordingId, {
              status: 'completed' as const,
              transcription: '',
              error: 'Silent — not transcribed'
            })
          } catch (updateErr) {
            console.error('[Whisperio] Failed to update recording:', updateErr)
            reportStuck()
          }
        }
        await window.api.dictation.sendResult('', sessionId, 'silent')
        return
      }

      const allSaid = async (): Promise<void> => {
        if (savedRecordingId) {
          await window.api.recordings.update(savedRecordingId, { status: 'completed' as const, transcription: said.join(' ') }).catch((updateErr) => {
            console.error('[Whisperio] Failed to update recording:', updateErr)
            reportStuck()
          })
        }
        await window.api.dictation.sendResult('', sessionId, 'said')
      }
      if (live && said.length > 0 && live.owed.length === 0) return await allSaid()

      // whisper.cpp (selfhosted) can't read webm, cloud providers want the small
      // original: always send the webm, plus a WAV only when selfhosted is in
      // the chain. Main picks the right one per provider (main/audioFormat.ts).
      const settings2 = await readSettings()
      const chain = settings2?.providerChain ?? []
      const plan = planAudioFormats(chain, settings2?.experimentalParakeet === true)
      let wavBuffer: ArrayBuffer | null = null
      let sendBuffer = arrayBuffer
      let sendFilename = 'audio.webm'
      if (live && said.length > 0) {
        // Only what main does not have yet. One piece goes as it is, more of them as one sound.
        const owed = await Promise.all(live.owed.map((piece) => piece.arrayBuffer()))
        sendBuffer = owed.length === 1 ? owed[0] : await joinToWav(owed)
        if (owed.length > 1) {
          sendFilename = 'audio.wav'
          wavBuffer = sendBuffer
        }
      }
      if (plan.needsWav && !wavBuffer) {
        try {
          wavBuffer = await webmToWav(sendBuffer)
          console.log(`[Whisperio] Converted to wav: ${wavBuffer.byteLength} bytes`)
        } catch (convErr) {
          console.error('[Whisperio] webm→wav conversion failed, local model will be skipped:', convErr)
        }
      }
      // Optional trim of long leading/trailing silence (opt-in). Only replaces the
      // upload; the recording saved above stays the untrimmed original. The trimmed
      // 16 kHz WAV is uncompressed, so it is used only when it is smaller than the
      // original upload AND under the provider size cap; otherwise the original goes.
      if (settings?.trimSilence === true && said.length === 0) {
        const trimmedWav = await trimmedWavOrNull(arrayBuffer)
        if (trimmedWav && shouldUseTrimmed(arrayBuffer.byteLength, trimmedWav.byteLength, chain)) {
          console.log(`[Whisperio] Silence trimmed: ${arrayBuffer.byteLength} -> ${trimmedWav.byteLength} bytes (wav)`)
          sendBuffer = trimmedWav
          sendFilename = 'audio.wav'
          // The trimmed WAV also satisfies WAV-only providers (selfhosted).
          if (plan.needsWav) wavBuffer = trimmedWav
        } else if (trimmedWav) {
          console.log(`[Whisperio] Silence trim skipped: trimmed wav ${trimmedWav.byteLength} B not smaller than original ${arrayBuffer.byteLength} B or over provider cap`)
        }
      }
      const text = await window.api.dictation.transcribe(sendBuffer, sendFilename, wavBuffer, savedRecordingId, sessionId)
      console.log(`[Whisperio] Transcription result: ${text.length} chars`) // never log what was said

      if (said.length > 0 && !text?.trim()) return await allSaid()

      // Update recording with successful transcription
      if (savedRecordingId) {
        try {
          await window.api.recordings.update(savedRecordingId, {
            status: 'completed' as const,
            transcription: text?.trim() ? [...said, text].join(' ') : '',
            ...(text?.trim() ? {} : { error: 'No speech was recognised' })
          })
        } catch (updateErr) {
          console.error('[Whisperio] Failed to update recording:', updateErr)
          reportStuck()
        }
      }

      if (text?.trim()) await window.api.dictation.sendResult(text, sessionId)
      else await window.api.dictation.sendResult('', sessionId, 'nothing')
    } catch (err) {
      console.error('[Whisperio] stopAndTranscribe error:', err)
      // Mark the saved recording as failed so the Recordings UI stops showing
      // it as "Processing..." forever, and surface the error text.
      if (savedRecordingId) {
        const message = err instanceof Error ? err.message : String(err)
        try {
          await window.api.recordings.update(savedRecordingId, {
            status: 'failed' as const,
            ...(said.length > 0 ? { transcription: said.join(' ') } : {}),
            error: message
          })
        } catch (updateErr) {
          console.error('[Whisperio] Failed to mark recording as failed:', updateErr)
          reportStuck()
        }
      }
      try {
        await window.api.dictation.sendResult('', sessionId)
      } catch (sendErr) {
        console.error('[Whisperio] Failed to send empty result:', sendErr)
      }
    }
  }, [release])

  const cancelRecording = useCallback(() => {
    startGuardRef.current.invalidate()
    discard()
  }, [discard])

  const setAside = useCallback(() => {
    const capture = captureRef.current
    if (!capture?.recorder) return
    startGuardRef.current.invalidate()
    asideRef.current = { capture, seconds: secondsOf(capture), finished: finishRecorder(capture) }
    release()
  }, [release])
  const undoCancel = useCallback((sessionId: number) => stopAndTranscribe(sessionId, true), [stopAndTranscribe])
  const forgetRecording = useCallback(() => { asideRef.current = null }, [])

  const pauseRecording = useCallback((on: boolean) => {
    const capture = captureRef.current
    const recorder = capture?.recorder
    if (!capture || !recorder || recorder.state === 'inactive' || on === (capture.pausedAt !== null)) return
    if (on) {
      recorder.requestData()
      recorder.pause()
      capture.pausedAt = Date.now()
    } else {
      capture.pausedMs += Date.now() - capture.pausedAt!
      capture.pausedAt = null
    }
    // Switched on before the recorder goes on, so that the first word is not cut off.
    capture.stream.getAudioTracks().forEach((t) => { t.enabled = !on })
    if (!on) recorder.resume()
  }, [])

  return { setAside, undoCancel, forgetRecording, pauseRecording, startRecording, startOutputRecording, startConversation, stopAndTranscribe, cancelRecording }
}
