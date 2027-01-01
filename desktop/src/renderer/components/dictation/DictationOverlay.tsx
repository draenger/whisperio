import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { useDictation } from '../../hooks/useDictation'
import { Ghost } from '../common/Ghost'
import { formatClock } from '../../formatClock'
import { playCue } from '../../audio/cue'
import { audioStaysHere } from '../../../shared/audioStaysHere'
import { barHint } from '../../../shared/barHint'

/** State as broadcast by the main process (hotkeyManager.ts's DictationState). */
type MainState = 'idle' | 'recording' | 'transcribing' | 'pasting' | 'command'

/** Local render phase — adds 'armed' (mic granted, recorder not yet live) and
 * 'done' (transient post-paste confirmation) on top of the main-process state,
 * matching docs/design/wz-overlay.jsx's phase set (armed/rec/cmd/proc/done). */
type Phase = 'armed' | 'recording' | 'command' | 'transcribing' | 'pasting' | 'done'

interface OverlayInfo {
  /** Shown in place of "Transcribing...". */
  notice?: string | null
  sessionId?: number
  sourceName: string
  stopHotkey: string
  /** true when the dictate hotkey runs hold-to-talk (release ends recording) */
  hold?: boolean
  recordingType: 'input' | 'output'
  /** A multi-speaker recording: saved to the history, not pasted. Escape does not cancel it. */
  conversation?: boolean
  sends?: boolean
  canCancel?: boolean
  /** A spoken command: it can be cancelled until the answer is there. */
  command?: boolean
  /** The AI is working on the clipboard (command mode). */
  rewriting?: boolean
  /** A conversation that is not being recorded for a moment. */
  paused?: boolean
  /** Seconds until the silence ends the recording. */
  endsIn?: number | null
  /** The silence ended it, nobody pressed anything. */
  bySilence?: boolean
  /** ... and the Enter that was asked for is not pressed. */
  enterLeftOut?: boolean
  /** The text is pasted while the person speaks. */
  live?: boolean
}

const OVL_ICONS = {
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM8 11V7a4 4 0 0 1 8 0v4',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z',
  check: 'M20 6L9 17l-5-5'
}

function Icon({ d, size = 12, style }: { d: string; size?: number; style?: React.CSSProperties }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={style}
    >
      <path d={d} />
    </svg>
  )
}

/** Green "on-device" pill: shown only when audioStaysHere() is certain. */
function OnDeviceBadge(): JSX.Element {
  return (
    <span style={styles.onDeviceBadge}>
      <Icon d={OVL_ICONS.lock} size={10} />
      on-device
    </span>
  )
}

/**
 * Resolves a --wsp-* token from tokens.css to its concrete value. tokens.css is
 * loaded in the overlay window (overlay.tsx); the overlay never stamps
 * data-theme/data-accent, so tokens resolve to their :root (dark/teal) defaults
 * — matching the intentionally theme-invariant pill. Used for colors handed to
 * the Ghost mascot's SVG `fill` presentation attribute, where a bare var()
 * reference isn't a reliable substitution target — so we keep tokens.css as the
 * single source of truth but pass a concrete color through.
 */
function useTokenColor(varName: string, fallback: string): string {
  const [value, setValue] = useState(fallback)
  useEffect(() => {
    const resolved = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
    if (resolved) setValue(resolved)
  }, [varName])
  return value
}

export function DictationOverlay(): JSX.Element {
  const [mainState, setMainState] = useState<MainState>('idle')
  const [overlayInfo, setOverlayInfo] = useState<OverlayInfo | null>(null)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [isLocalProvider, setIsLocalProvider] = useState(false)
  const [doneWordCount, setDoneWordCount] = useState<number | null>(null)
  /** Dictations without a text and without a copy in the history. */
  const [unsaved, setUnsaved] = useState(0)
  const [waitingSaved, setWaitingSaved] = useState(false)
  const [canUndo, setCanUndo] = useState<boolean | 'rest'>(false)
  const [barKey, setBarKey] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const [needsSetup, setNeedsSetup] = useState(false)
  // Reported by the window that records, so the bar tells the truth on every display.
  const [micLive, setMicLive] = useState(false)
  const { startRecording, startOutputRecording, startConversation, stopAndTranscribe, cancelRecording, pauseRecording, setAside, undoCancel, forgetRecording } =
    useDictation()
  // Lead teal accent, sourced from tokens.css (--wsp-accent) — see useTokenColor.
  const accentTeal = useTokenColor('--wsp-accent', '#1cc8b4')

  // Listen for state changes from main process
  useEffect(() => {
    const unsub = window.api.dictation.onStateChanged((state: string) => {
      setMainState(state as MainState)
      if (state === 'idle') {
        setOverlayInfo(null)
      }
    })
    return unsub
  }, [])

  useEffect(() => window.api.dictation.onMicLive(setMicLive), [])

  // After a paste, main shows the bar once more for a moment with the word count.
  useEffect(() => window.api.dictation.onPasted(setDoneWordCount), [])
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => window.api.dictation.onNote?.(setNote), [])

  useEffect(() => window.api.dictation.onWaitingSaved?.(setWaitingSaved), [])
  useEffect(() => window.api.dictation.onWaitingWhy?.(setWhy), [])
  useEffect(() => window.api.dictation.onNeedsSetup?.(setNeedsSetup), [])
  useEffect(() => window.api.dictation.onBarKey?.(setBarKey), [])
  useEffect(() => window.api.dictation.onUnsaved?.((count) => {
    setUnsaved(count)
    setIsLocalProvider(false) // a second try may go elsewhere, and only a new session asks
  }), [])

  // Counts from the moment the microphone is open. Display-only: the duration
  // that gets saved is computed separately in useDictation.ts.
  const counted = useRef(0)
  const paused = overlayInfo?.paused === true
  useEffect(() => {
    if (!micLive) {
      counted.current = 0
      setElapsedSec(0)
      return undefined
    }
    if (paused) return undefined
    const from = Date.now() - counted.current
    const count = (): void => {
      counted.current = Date.now() - from
      setElapsedSec(Math.floor(counted.current / 1000))
    }
    const iv = setInterval(count, 250)
    return () => {
      clearInterval(iv)
      count()
    }
  }, [micLive, paused])

  // Listen for overlay info from main process
  useEffect(() => {
    const unsub = window.api.dictation.onOverlayInfo((info: OverlayInfo) => {
      // A notice comes alone and is added to what is known already.
      setOverlayInfo((known) => (known || info.sourceName ? { ...known, ...info } : null))
    })
    return unsub
  }, [])

  // Whether the audio can only stay on this computer. Asked at the start of every session.
  useEffect(() => {
    const resolveLocalProvider = async (): Promise<void> => {
      setIsLocalProvider(false) // until it is certain
      try {
        setIsLocalProvider(audioStaysHere(await window.api.settings.load()))
      } catch (err) {
        console.error('[Whisperio] Failed to resolve the providers for the overlay badge:', err)
      }
    }

    const unsubActivate = window.api.dictation.onActivate((sessionId, live) => {
      resolveLocalProvider()
      startRecording(sessionId, live)
    })
    const unsubActivateOutput = window.api.dictation.onActivateOutput((sessionId) => {
      resolveLocalProvider()
      startOutputRecording(sessionId)
    })
    const unsubActivateConversation = window.api.dictation.onActivateConversation((sessionId) => {
      setIsLocalProvider(false) // only cloud providers tell speakers apart
      startConversation(sessionId)
    })
    const unsubDeactivate = window.api.dictation.onDeactivate((sessionId) => {
      stopAndTranscribe(sessionId).catch((err) => {
        console.error('[Whisperio] onDeactivate error:', err)
      })
    })
    const unsubCancel = window.api.dictation.onCancel(() => {
      cancelRecording()
    })
    return () => {
      unsubActivate()
      unsubActivateOutput()
      unsubActivateConversation()
      unsubDeactivate()
      unsubCancel()
    }
  }, [startRecording, startOutputRecording, startConversation, stopAndTranscribe, cancelRecording])

  useEffect(() => window.api.dictation.onPause?.(pauseRecording), [pauseRecording])
  useEffect(() => window.api.dictation.onUndoOffer?.(setCanUndo), [])
  useEffect(() => window.api.dictation.onSetAside?.(setAside), [setAside])
  useEffect(() => window.api.dictation.onUndo?.((id) => void undoCancel(id)), [undoCancel])
  useEffect(() => window.api.dictation.onForget?.(forgetRecording), [forgetRecording])

  // Last of the listeners: from here on nothing is missed, and main repeats what already was.
  useEffect(() => window.api.dictation.reportReady?.(), [])

  useEffect(() => window.api.dictation.onCue?.(playCue), [])
  useEffect(() => {
    const report = (): void => window.api.dictation.reportBarVisible?.(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [])

  // The microphone waits for both reports: Stop is in the page, and it has been painted. The second
  // frame starts when the first one has been handed over for drawing. A covered window gets no
  // frames; main then goes on with the first report alone and gives a sound.
  const sessionId = overlayInfo?.sessionId
  const capturing = mainState === 'recording' || mainState === 'command'
  useEffect(() => {
    if (!capturing || sessionId === undefined || !document.querySelector('[data-testid="overlay-stop"]')) return undefined
    window.api.dictation.reportBarReady?.(sessionId)
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        window.api.dictation.reportBarShown?.(sessionId)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [capturing, sessionId])

  if (mainState === 'idle' && doneWordCount === null) {
    if (note) return <NoteBar note={note} />
    if (needsSetup) return <SetupBar />
    if (canUndo) return <UndoBar rest={canUndo === 'rest'} barKey={barKey} />
    return unsaved > 0 ? <UnsavedBar key={unsaved} count={unsaved} saved={waitingSaved} why={why} barKey={barKey} /> : <div />
  }

  // 'armed' = session started but the mic isn't live yet — a real, brief window
  // (getUserMedia/recorder startup), not a fabricated delay. A running session
  // always wins over the confirmation of the previous one.
  const phase: Phase =
    mainState === 'idle'
      ? 'done'
      : mainState === 'recording' || mainState === 'command'
        ? micLive
          ? mainState
          : 'armed'
        : mainState

  const isCommand = phase === 'command'
  const isOutputRecording = overlayInfo?.recordingType === 'output'

  // Color scheme based on recording type (Rezme teal for input dictation);
  // command mode gets its own sky accent, distinct from input/output colors.
  // Output-recording blue is a delta-add feature with no --wsp token (REPORT).
  const OUTPUT_BLUE = '#3b82f6'
  const cmdAccent = 'var(--wsp-accent-2-light)' // = #7cc0fb (sky)
  // accentColor feeds the Ghost's SVG fill (recording/transcribing/pasting) AND
  // the CSS waveform. For teal it is the concrete token value (accentTeal) so it
  // renders in the SVG presentation attribute; command mode has no ghost, so its
  // sky var() is only ever consumed in CSS.
  const accentColor = isCommand ? cmdAccent : isOutputRecording ? OUTPUT_BLUE : accentTeal
  const dotColor = isOutputRecording ? OUTPUT_BLUE : 'var(--wsp-rec-dot)' // rec = red dot
  // 0.6-alpha dot glows have no matching --wsp token (danger-glow is .30) — REPORT.
  const dotGlow = isOutputRecording ? 'rgba(59, 130, 246, 0.6)' : 'rgba(239, 68, 68, 0.6)'
  const borderColor = isCommand
    ? 'rgba(124, 192, 251, 0.42)' // sky @ .42 — no token (REPORT)
    : isOutputRecording
      ? 'rgba(59, 130, 246, 0.3)' // output blue — no token (REPORT)
      : 'var(--wsp-pill-border)' // = rgba(28, 200, 180, 0.30)
  // 0.1-alpha inner-ring shadows have no matching --wsp token (accent-glow is .30) — REPORT.
  const shadowColor = isCommand
    ? 'rgba(124, 192, 251, 0.1)'
    : isOutputRecording
      ? 'rgba(59, 130, 246, 0.1)'
      : 'rgba(28, 200, 180, 0.1)'

  const sourceName = overlayInfo?.sourceName ?? 'Microphone'
  // Also while the microphone opens: the keys work from the first moment.
  const hint = capturing && overlayInfo ? barHint({ ...overlayInfo, command: mainState === 'command' }) : null

  return (
    <div style={styles.container}>
      <div
        style={{
          ...styles.pill,
          border: `1px solid ${borderColor}`,
          boxShadow: `0 2px 12px rgba(0, 0, 0, 0.45), 0 0 0 1px ${shadowColor}`,
          opacity: phase === 'armed' ? 0.85 : 1
        }}
        data-testid="overlay-pill"
      >
        <div style={styles.row}>
        {phase === 'armed' && (
          <>
            <Icon d={OVL_ICONS.mic} size={14} style={{ color: 'rgba(255, 255, 255, 0.55)' }} />
            <span style={styles.armedText}>Starting...</span>
            {isLocalProvider && <OnDeviceBadge />}
            <StopButton />
          </>
        )}
        {phase === 'recording' && (
          <>
            {/* A pause needs the room for its words. */}
            {!paused && <Ghost mode="listening" size={28} bodyColor={accentColor} />}
            <div
              style={{
                ...styles.dot,
                ...(paused ? { background: 'rgba(255, 255, 255, 0.4)', animation: 'none' } : { background: dotColor, boxShadow: `0 0 8px ${dotGlow}` })
              }}
            />
            <span style={{ ...styles.text, ...styles.source, ...(paused ? { fontSize: '12px', letterSpacing: 0 } : {}) }} title={sourceName} data-testid="overlay-source">{paused ? 'Paused, nothing is recorded' : sourceName}</span>
            {!paused && <WaveformBars accentColor={accentColor} />}
            <span style={styles.timer}>{formatClock(elapsedSec)}</span>
            {isLocalProvider && !hint && !paused && <OnDeviceBadge />}
            {overlayInfo?.conversation && (
              <button type="button" onClick={() => void window.api.conversation.pause(!paused)} style={styles.button}>{paused ? 'Resume' : 'Pause'}</button>
            )}
            <StopButton />
          </>
        )}
        {phase === 'command' && (
          <>
            <div
              style={{
                ...styles.dot,
                background: dotColor,
                boxShadow: `0 0 8px ${dotGlow}`
              }}
            />
            <span style={styles.commandBadge}>
              <Icon d={OVL_ICONS.bolt} size={10} />
              COMMAND
            </span>
            <span style={styles.text}>Listening for a command</span>
            <WaveformBars accentColor={accentColor} />
            <span style={styles.timer}>{formatClock(elapsedSec)}</span>
            <StopButton />
          </>
        )}
        {phase === 'transcribing' && (
          <>
            {/* The question needs the room. */}
            {!overlayInfo?.notice && <Ghost mode="thinking" size={28} bodyColor={accentColor} />}
            <span style={styles.text} role="status">{overlayInfo?.notice ?? (overlayInfo?.rewriting ? 'Rewriting...' : overlayInfo?.conversation ? 'Saving...' : overlayInfo?.bySilence ? 'Silence. Transcribing...' : 'Transcribing...')}</span>
            {!overlayInfo?.notice && (
              <span style={styles.progressTrack}>
                <span style={styles.progressSweep} />
              </span>
            )}
            {isLocalProvider && !overlayInfo?.command && !overlayInfo?.notice && <OnDeviceBadge />}
            {/* A conversation is only being saved here. In a dictation Escape belongs to the other programs again. */}
            {overlayInfo && !overlayInfo.conversation && (
              <button
                type="button"
                title={overlayInfo.command && overlayInfo.canCancel ? 'Cancel (Esc)' : 'Cancel'}
                onClick={() => window.api.dictation.requestCancel()}
                style={styles.button}
              >
                Cancel
              </button>
            )}
          </>
        )}
        {phase === 'pasting' && (
          <>
            <Ghost mode="wave" size={28} bodyColor={accentColor} />
            <span style={styles.text}>Pasting...</span>
          </>
        )}
        {phase === 'done' && (
          <>
            <span style={styles.doneCheck}>
              <Icon d={OVL_ICONS.check} size={10} />
            </span>
            <span style={styles.text}>Pasted</span>
            <span style={styles.doneWordCount}>
              {doneWordCount} word{doneWordCount === 1 ? '' : 's'}
            </span>
          </>
        )}
        </div>
        {phase === 'transcribing' && overlayInfo?.enterLeftOut && !overlayInfo.notice && (
          <div style={styles.hint} role="status">You pressed nothing, so Enter is left out</div>
        )}
        {hint && (
          <div style={styles.hint} data-testid="overlay-hint">
            <span style={styles.hintFinish}>{hint.finish}</span>
            {hint.cancel && <span style={styles.hintCancel}>&nbsp;&middot; {hint.cancel}</span>}
            {/* Here it does not take the place of the microphone's name. */}
            {isLocalProvider && phase === 'recording' && <span style={{ marginLeft: '8px', flexShrink: 0 }}><OnDeviceBadge /></span>}
          </div>
        )}
      </div>
    </div>
  )
}

/** Nothing to paste, and nothing to decide either. */
function NoteBar({ note }: { note: string }): JSX.Element {
  return (
    <div style={styles.container}>
      <div
        style={{ ...styles.pill, border: '1px solid var(--wsp-pill-border)', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.45)' }}
        data-testid="overlay-note"
      >
        <div style={styles.row}>
          <Icon d={OVL_ICONS.mic} size={14} style={{ color: 'rgba(255, 255, 255, 0.55)' }} />
          <span style={styles.text} role="status">{note}</span>
        </div>
      </div>
    </div>
  )
}

/** A hotkey was pressed, but nobody can make the text yet. */
function SetupBar(): JSX.Element {
  return (
    <div style={styles.container}>
      <div
        style={{ ...styles.pill, border: '1px solid var(--wsp-pill-border)', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.45)' }}
        data-testid="overlay-setup"
      >
        <div style={styles.row}>
          <span style={styles.text} role="status">Set up a provider first</span>
          <button type="button" onClick={() => window.api.settings.openTab('providers')} style={styles.button}>Open Settings</button>
        </div>
        <div style={styles.hint}>Whisperio needs an API key or a local model</div>
      </div>
    </div>
  )
}

/** Shown for a few seconds after Escape. The microphone is closed already. */
function UndoBar({ rest, barKey }: { /** A part is pasted already. */ rest: boolean; barKey: string | null }): JSX.Element {
  return (
    <div style={styles.container}>
      <div
        style={{ ...styles.pill, border: '1px solid var(--wsp-pill-border)', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.45)' }}
        data-testid="overlay-undo"
      >
        <div style={styles.row}>
          <span style={styles.text} role="status">{rest ? 'The last words are not pasted' : 'Dictation cancelled'}</span>
          <button type="button" title="Transcribe it after all" onClick={() => window.api.dictation.requestUndo()} style={styles.button}>{rest ? 'Paste them' : 'Undo'}</button>
        </div>
        {barKey && <div style={styles.hint}>{`${barKey} does the same`}</div>}
      </div>
    </div>
  )
}

/** No text came. A recording that exists only in memory stays until the person decides; a saved one is in Recordings anyway. */
function UnsavedBar({ count, saved, why, barKey }: { count: number; saved: boolean; why: string; barKey: string | null }): JSX.Element {
  const [sure, setSure] = useState(false)
  const first = useRef<HTMLButtonElement>(null)
  /** When the hotkey brought the keyboard here; null = it is elsewhere, and the bar works with the mouse. */
  const [byKey, setByKey] = useState<number | null>(null)
  useEffect(() => window.api.dictation.onChoose?.(() => {
    setByKey(Date.now())
    first.current?.focus()
  }), [])
  useEffect(() => {
    if (byKey === null) return undefined
    const gone = (): void => {
      setByKey(null)
      window.api.dictation.leaveBar(false)
    }
    window.addEventListener('blur', gone)
    return () => window.removeEventListener('blur', gone)
  }, [byKey])
  const goBack = (): void => {
    if (byKey === null) return
    setByKey(null)
    window.api.dictation.leaveBar(true)
  }
  const decide = (action: 'retry' | 'save' | 'discard'): void => {
    window.api.dictation.decideUnsaved(action)
    goBack()
  }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (byKey === null) return
    if (e.key === 'Escape') goBack()
    else if (e.key === 'Tab') {
      // Round and round here: past the last button the keyboard would leave the page, and Esc with it.
      e.preventDefault()
      const all = [...e.currentTarget.querySelectorAll('button')]
      const next = all.indexOf(document.activeElement as HTMLButtonElement) + (e.shiftKey ? -1 : 1)
      all[(next + all.length) % all.length]?.focus()
    }
    // The Enter of the hotkey itself may still be held down.
    else if (e.key === 'Enter' && (e.repeat || Date.now() - byKey < 400)) e.preventDefault()
  }
  return (
    <div style={styles.container} onKeyDown={onKeyDown} data-keys={byKey === null ? undefined : ''}>
      <div
        style={{ ...styles.pill, border: '1px solid var(--wsp-pill-border)', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.45)' }}
        data-testid="overlay-unsaved"
      >
        <div style={styles.row}>
          <span style={styles.text} role="status">{count > 1 ? `${count} not transcribed` : 'Not transcribed'}</span>
          <button ref={first} type="button" onClick={() => decide('retry')} style={styles.button}>Try again</button>
          {saved && <button type="button" title="It stays in Recordings" onClick={() => decide('discard')} style={styles.button}>Close</button>}
          {!saved && <button type="button" title="Save the recording in Recordings" onClick={() => decide('save')} style={styles.button}>Save</button>}
          {!saved && <button
            type="button"
            title="Delete the recording"
            onClick={() => { if (sure) decide('discard'); else setSure(true) }}
            onBlur={() => setSure(false)}
            style={styles.button}
          >
            {sure ? 'Really?' : 'Discard'}
          </button>}
        </div>
        {why && <div style={styles.hint} title={why} role="status"><span style={styles.hintFinish}>{why}</span></div>}
        {(byKey !== null || barKey) && (
          <div style={styles.hint} role="status">
            {byKey !== null ? 'Tab to move, Enter to choose, Esc to go back' : `${barKey} to choose with the keyboard`}
          </div>
        )}
      </div>
    </div>
  )
}

function StopButton(): JSX.Element {
  return (
    <button
      type="button"
      data-testid="overlay-stop"
      aria-label="Stop recording"
      title="Stop recording"
      onClick={() => window.api.dictation.requestStop()}
      style={styles.stop}
    >
      <span style={styles.stopIcon} />
    </button>
  )
}

/** The middle bar moves most. */
const BAR_SHARE = [0.55, 0.8, 1, 0.8, 0.55]
const barHeight = (level: number, share: number): string => `scaleY(${(0.15 + 0.85 * level * share).toFixed(2)})`

/** The real loudness of the microphone: flat bars mean that it hears nothing. */
function WaveformBars({ accentColor }: { accentColor: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // Straight into the page, so the rest of the bar is not drawn again ten times a second.
  useEffect(() => window.api.dictation.onLevel?.((level) => {
    Array.from(ref.current?.children ?? []).forEach((bar, i) => { (bar as HTMLElement).style.transform = barHeight(level, BAR_SHARE[i]) })
  }), [])
  return (
    <div ref={ref} style={styles.waveform} data-testid="overlay-level" aria-hidden="true">
      {BAR_SHARE.map((share, i) => <div key={i} style={{ ...styles.bar, background: accentColor, transform: barHeight(0, share) }} />)}
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'flex-end',
    // Room for the whole shadow: the window ends here.
    paddingBottom: '14px',
    boxSizing: 'border-box',
    background: 'transparent'
  },
  pill: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '4px',
    // The window is 420 px wide; the rest is for the shadow.
    maxWidth: '396px',
    boxSizing: 'border-box',
    padding: '10px 16px',
    borderRadius: '30px',
    // Cool-dark pill, theme-invariant (docs/design/tokens.css).
    background: 'var(--wsp-pill-bg)',
    backdropFilter: 'blur(20px)',
    cursor: 'default',
    transition: 'opacity 0.2s'
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '10px',
    maxWidth: '100%',
    whiteSpace: 'nowrap'
  },
  // The name gives way first: the time, the badge and Stop always stay whole.
  source: {
    flex: '0 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  },
  hint: {
    display: 'flex',
    alignItems: 'center',
    maxWidth: '100%',
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: '11px',
    lineHeight: '14px',
    fontFamily: 'var(--wsp-font-sans)',
    whiteSpace: 'nowrap'
  },
  hintFinish: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  },
  hintCancel: {
    flexShrink: 0
  },
  dot: {
    flexShrink: 0,
    width: '10px',
    height: '10px',
    borderRadius: '50%',
    animation: 'wzpulse 1.5s ease-in-out infinite'
  },
  stop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    border: 'none',
    borderRadius: '50%',
    background: 'rgba(255, 255, 255, 0.14)',
    cursor: 'pointer',
    flexShrink: 0
  },
  button: {
    flexShrink: 0,
    height: '24px',
    padding: '0 10px',
    border: 'none',
    borderRadius: '12px',
    background: 'rgba(255, 255, 255, 0.14)',
    color: '#fff',
    fontFamily: 'var(--wsp-font-sans)',
    fontSize: '11px',
    cursor: 'pointer'
  },
  stopIcon: {
    width: '9px',
    height: '9px',
    borderRadius: '2px',
    background: 'rgba(255, 255, 255, 0.9)'
  },
  text: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: '13px',
    fontFamily: 'var(--wsp-font-sans)',
    fontWeight: 500,
    letterSpacing: '0.02em'
  },
  timer: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: '11.5px',
    fontFamily: 'var(--wsp-font-mono)'
  },
  armedText: {
    fontSize: '12px',
    fontWeight: 500,
    color: 'rgba(255, 255, 255, 0.6)',
    fontFamily: 'var(--wsp-font-sans)'
  },
  onDeviceBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontFamily: 'var(--wsp-font-mono)',
    fontSize: '10px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    color: 'var(--wsp-ondevice-fg)',
    padding: '1px 8px',
    borderRadius: '999px',
    background: 'var(--wsp-ondevice-bg)',
    border: '1px solid var(--wsp-ondevice-border)'
  },
  commandBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontFamily: 'var(--wsp-font-mono)',
    fontSize: '10px',
    fontWeight: 700,
    letterSpacing: '0.1em',
    color: 'var(--wsp-accent-2-light)', // = #7cc0fb (sky)
    padding: '3px 8px',
    borderRadius: '999px',
    // sky @ .12/.32 tints have no --wsp token (no accent-2-light-rgb triplet) — REPORT.
    background: 'rgba(124, 192, 251, 0.12)',
    border: '1px solid rgba(124, 192, 251, 0.32)'
  },
  doneCheck: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    borderRadius: '50%',
    background: 'var(--wsp-success)',
    color: '#04231a' // dark ink on the green check — no --wsp token (REPORT)
  },
  doneWordCount: {
    fontFamily: 'var(--wsp-font-mono)',
    fontSize: '11px',
    color: 'rgba(255, 255, 255, 0.5)'
  },
  progressTrack: {
    position: 'relative',
    // Gives way first when the badge and Cancel need the room.
    flex: '0 1 64px',
    minWidth: 0,
    height: '4px',
    borderRadius: '2px',
    background: 'rgba(255, 255, 255, 0.12)',
    overflow: 'hidden'
  },
  progressSweep: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '26px',
    borderRadius: '2px',
    // Teal -> sky, distinct from the recording red dot (docs/design/tokens.css).
    background: 'var(--wsp-progress-gradient)',
    animation: 'wzprog 1.1s ease-in-out infinite'
  },
  waveform: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    gap: '3px',
    height: '20px'
  },
  bar: {
    width: '3px',
    height: '100%',
    borderRadius: '2px',
    transition: 'transform 0.1s linear',
    transformOrigin: 'center'
  }
}

// Inject global keyframe animations
const styleEl = document.createElement('style')
styleEl.textContent = `
  @keyframes wzpulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.5; transform: scale(0.85); }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; }
  }
  @keyframes wzprog {
    0% { left: -26px; }
    100% { left: 64px; }
  }
`
document.head.appendChild(styleEl)
