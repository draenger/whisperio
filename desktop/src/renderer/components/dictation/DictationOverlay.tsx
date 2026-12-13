import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { useDictation } from '../../hooks/useDictation'
import { Ghost } from '../common/Ghost'

/**
 * State as broadcast by the main process (hotkeyManager.ts's DictationState).
 * 'command' is not emitted by hotkeyManager today — it is reserved for a
 * future COMMAND-mode main-process state machine (see wz-overlay.jsx's 'cmd'
 * phase). Rendered defensively below so the overlay still compiles/works
 * unchanged if that state never arrives.
 */
type MainState = 'idle' | 'recording' | 'transcribing' | 'pasting' | 'command'

/** Local render phase — adds 'armed' (mic granted, recorder not yet live) and
 * 'done' (transient post-paste confirmation) on top of the main-process state,
 * matching docs/design/wz-overlay.jsx's phase set (armed/rec/cmd/proc/done). */
type Phase = 'armed' | 'recording' | 'command' | 'transcribing' | 'pasting' | 'done'

interface OverlayInfo {
  sourceName: string
  stopHotkey: string
  /** true when the dictate hotkey runs hold-to-talk (release ends recording) */
  hold?: boolean
  /** true once audio is actually being captured (reported by the recording window) */
  live?: boolean
  /** true when this recording will press Enter after pasting */
  autoSend?: boolean
  /** Title of the pinned window the text will go to, if any. */
  pinnedTitle?: string
  recordingType: 'input' | 'output'
}

const OVL_ICONS = {
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM8 11V7a4 4 0 0 1 8 0v4',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z',
  stop: 'M7 7h10v10H7z',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6L9 17l-5-5'
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen - 3) + '...'
}

/** "0:07" mono timer text — mirrors docs/design/wz-overlay.jsx's timer, purely
 * a renderer-local display value (no IPC): counts seconds while `active`. */
function formatTimer(totalSeconds: number): string {
  return `0:${String(totalSeconds % 60).padStart(2, '0')}`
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

/** Green "on-device" pill — shown in armed/recording/transcribing whenever the
 * resolved primary STT provider (settings.providerChain[0], falling back to
 * settings.sttProvider, same resolution transcribe.ts uses) is the local/
 * selfhosted engine. Real data, no fabrication. */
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
  const prevMainStateRef = useRef<MainState>('idle')
  const { startRecording, startOutputRecording, stopAndTranscribe, cancelRecording, isRecording, lastWordCount } =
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

  // Transient 'done' confirmation: right after the main process finishes a
  // pasting phase and drops back to idle, hold a green check + real word
  // count on screen for ~1.2s instead of disappearing instantly.
  useEffect(() => {
    const prev = prevMainStateRef.current
    prevMainStateRef.current = mainState
    // A new session started while "Pasted" was still showing: show the recording (and its
    // Stop button) at once; the confirmation timer was just cleared and would never end it.
    if (mainState !== 'idle') setDoneWordCount(null)
    if (prev === 'pasting' && mainState === 'idle' && lastWordCount !== null) {
      setDoneWordCount(lastWordCount)
      const t = setTimeout(() => setDoneWordCount(null), 1200)
      return () => clearTimeout(t)
    }
    return undefined
  }, [mainState, lastWordCount])

  // Local mono timer while listening — display-only, ticks from 0 each time
  // recording (or command listening) starts. No IPC involved: the real
  // recording duration used for transcription bookkeeping is computed
  // separately in useDictation.ts.
  useEffect(() => {
    if (mainState !== 'recording' && mainState !== 'command') {
      setElapsedSec(0)
      return undefined
    }
    const iv = setInterval(() => setElapsedSec((s) => s + 1), 1000)
    return () => clearInterval(iv)
  }, [mainState])

  // every overlay (not only the recording one) shows the on-device badge
  const sessionLive = mainState === 'recording' || mainState === 'command'
  useEffect(() => {
    if (!sessionLive) return
    window.api.settings
      .load()
      .then((settings) => {
        const chain =
          settings.providerChain && settings.providerChain.length > 0
            ? settings.providerChain
            : [settings.sttProvider || 'openai']
        setIsLocalProvider(chain[0] === 'selfhosted')
      })
      .catch((err) => console.error('[Whisperio] Failed to resolve primary provider for overlay badge:', err))
  }, [sessionLive])

  // Listen for overlay info from main process
  useEffect(() => {
    const unsub = window.api.dictation.onOverlayInfo((info: OverlayInfo) => {
      setOverlayInfo(info)
    })
    return unsub
  }, [])

  // Recording commands: only the primary overlay window receives these.
  useEffect(() => {
    const unsubActivate = window.api.dictation.onActivate((sessionId) => {
      startRecording(sessionId)
    })
    const unsubActivateOutput = window.api.dictation.onActivateOutput((sessionId) => {
      startOutputRecording(sessionId)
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
      unsubDeactivate()
      unsubCancel()
    }
  }, [startRecording, startOutputRecording, stopAndTranscribe, cancelRecording])

  if (mainState === 'idle' && doneWordCount === null) {
    return <div />
  }

  // 'armed' = hotkey session started (overlay shown, main state 'recording')
  // but the mic isn't live yet — a real, brief window (getUserMedia/recorder
  // startup), not a fabricated delay.
  const phase: Phase =
    doneWordCount !== null
      ? 'done'
      : mainState === 'command'
        ? 'command'
        : mainState === 'recording'
          ? // only one overlay window records; the others learn it from main
            isRecording || overlayInfo?.live
            ? 'recording'
            : 'armed'
          : mainState === 'transcribing'
            ? 'transcribing'
            : 'pasting'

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

  const sourceName = overlayInfo?.sourceName || 'Microphone'
  const stopHotkey = overlayInfo?.stopHotkey || 'hotkey'

  const showHint = phase === 'recording' || phase === 'command'
  // Stop / Cancel by mouse: always available, even when the stop key never arrives
  // (e.g. a headset button that goes silent while its microphone is open).
  const showControls = showHint || phase === 'armed'
  // Always on screen: which key ends the recording and which one throws it away.
  const hintText = (
    <>
      {overlayInfo?.hold && !isCommand ? (
        <>Release <b>{stopHotkey}</b> to finish</>
      ) : (
        <>Finish: <b>{stopHotkey}</b></>
      )}
      {' '}&middot; Cancel: <b>Esc</b>
      {overlayInfo?.autoSend && <> &middot; sends Enter</>}
      {isCommand && <> &middot; rewrites the clipboard</>}
    </>
  )

  return (
    <div style={styles.container}>
      <div
        style={{
          ...styles.pill,
          // With the key hint inside, the top padding shrinks a little so the main
          // row sits slightly higher and the hint line tucks in underneath it.
          padding:
            phase === 'armed'
              ? '7px 14px 6px'
              : showControls
                ? '9px 20px 7px'
                : '12px 20px',
          border: `1px solid ${borderColor}`,
          boxShadow: `0 8px 32px rgba(0, 0, 0, 0.5), 0 0 0 1px ${shadowColor}`,
          opacity: phase === 'armed' ? 0.85 : 1
        }}
      >
        <div style={styles.row}>
          {phase === 'armed' && (
            <>
              <Icon d={OVL_ICONS.mic} size={14} style={{ color: 'rgba(255, 255, 255, 0.55)' }} />
              <span style={styles.armedHotkey}>Starting microphone…</span>
              {isLocalProvider && <OnDeviceBadge />}
            </>
          )}
          {phase === 'recording' && (
            <>
              <Ghost mode="listening" size={28} bodyColor={accentColor} />
              <div
                style={{
                  ...styles.dot,
                  background: dotColor,
                  boxShadow: `0 0 8px ${dotGlow}`
                }}
              />
              <span style={styles.source} title={sourceName} data-testid="overlay-source">
                {sourceName}
              </span>
              {overlayInfo?.pinnedTitle && (
                <span style={styles.pinned} title={overlayInfo.pinnedTitle}>
                  📌 {truncate(overlayInfo.pinnedTitle, 18)}
                </span>
              )}
              <WaveformBars accentColor={accentColor} />
              <span style={styles.timer}>{formatTimer(elapsedSec)}</span>
              {isLocalProvider && <OnDeviceBadge />}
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
              <span style={styles.source} title={sourceName} data-testid="overlay-source">
                {sourceName}
              </span>
              <WaveformBars accentColor={accentColor} />
              <span style={styles.timer}>{formatTimer(elapsedSec)}</span>
            </>
          )}
          {showControls && (
            <span style={styles.controls}>
              <button
                type="button"
                aria-label="Stop and transcribe"
                title="Stop and transcribe"
                style={{ ...styles.control, color: accentColor }}
                onClick={() => window.api.dictation.requestStop?.()}
              >
                <Icon d={OVL_ICONS.stop} size={14} />
              </button>
              <button
                type="button"
                aria-label="Cancel recording"
                title="Cancel (discard)"
                style={styles.control}
                onClick={() => window.api.dictation.requestCancel?.()}
              >
                <Icon d={OVL_ICONS.close} size={14} />
              </button>
            </span>
          )}
          {phase === 'transcribing' && (
            <>
              <Ghost mode="thinking" size={28} bodyColor={accentColor} />
              <span style={styles.text}>Transcribing...</span>
              <span style={styles.progressTrack}>
                <span style={styles.progressSweep} />
              </span>
              {isLocalProvider && <OnDeviceBadge />}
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
        {showControls && (
          // Which key ends the recording and which one throws it away: inside the
          // pill, small and greyed out, under the main row.
          <div style={styles.keysHint} data-testid="overlay-keys">
            {hintText}
          </div>
        )}
      </div>
    </div>
  )
}

function WaveformBars({ accentColor }: { accentColor: string }): JSX.Element {
  return (
    <div style={styles.waveform}>
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          style={{
            ...styles.bar,
            background: accentColor,
            animationDelay: `${i * 0.15}s`
          }}
        />
      ))}
      <style>{`
        @keyframes waveform-bounce {
          0%, 100% { transform: scaleY(0.4); }
          50% { transform: scaleY(1); }
        }
      `}</style>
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
    background: 'transparent'
  },
  pill: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '3px',
    maxWidth: 'calc(100% - 24px)',
    borderRadius: '50px',
    // Cool-dark pill, theme-invariant (docs/design/tokens.css).
    background: 'var(--wsp-pill-bg)',
    backdropFilter: 'blur(20px)',
    cursor: 'default',
    transition: 'opacity 0.2s, padding 0.2s'
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    maxWidth: '100%'
  },
  keysHint: {
    maxWidth: '100%',
    color: 'rgba(255, 255, 255, 0.42)',
    fontSize: '10.5px',
    lineHeight: '13px',
    fontFamily: "'IBM Plex Sans', sans-serif",
    fontWeight: 400,
    letterSpacing: '0.02em',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  },
  dot: {
    width: '10px',
    height: '10px',
    borderRadius: '50%',
    animation: 'wzpulse 1.5s ease-in-out infinite'
  },
  text: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: '13px',
    fontFamily: "'IBM Plex Sans', sans-serif",
    fontWeight: 500,
    letterSpacing: '0.02em'
  },
  timer: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: '11.5px',
    fontFamily: "'JetBrains Mono', monospace"
  },
  controls: {
    display: 'inline-flex',
    gap: '6px'
  },
  control: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    padding: 0,
    borderRadius: '50%',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    background: 'rgba(255, 255, 255, 0.08)',
    color: 'rgba(255, 255, 255, 0.75)',
    cursor: 'pointer'
  },
  pinned: {
    fontSize: '11px',
    color: 'rgba(255, 255, 255, 0.75)',
    fontFamily: "'IBM Plex Sans', sans-serif",
    whiteSpace: 'nowrap'
  },
  source: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: '13px',
    fontFamily: "'IBM Plex Sans', sans-serif",
    fontWeight: 500,
    maxWidth: '170px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap'
  },
  armedHotkey: {
    fontSize: '12px',
    fontWeight: 500,
    color: 'rgba(255, 255, 255, 0.6)',
    fontFamily: "'IBM Plex Sans', sans-serif"
  },
  onDeviceBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    whiteSpace: 'nowrap',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '10px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    color: 'var(--wsp-ondevice-fg)',
    padding: '3px 8px',
    borderRadius: '999px',
    background: 'var(--wsp-ondevice-bg)',
    border: '1px solid var(--wsp-ondevice-border)'
  },
  commandBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontFamily: "'JetBrains Mono', monospace",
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
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '11px',
    color: 'rgba(255, 255, 255, 0.5)'
  },
  progressTrack: {
    position: 'relative',
    width: '64px',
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
    alignItems: 'center',
    gap: '3px',
    height: '20px'
  },
  bar: {
    width: '3px',
    height: '100%',
    borderRadius: '2px',
    animation: 'waveform-bounce 0.8s ease-in-out infinite',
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
  @keyframes wzprog {
    0% { left: -26px; }
    100% { left: 64px; }
  }
`
document.head.appendChild(styleEl)
