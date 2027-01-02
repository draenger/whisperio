import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { type Theme } from '../../theme'
import { blocksTyping, hotkeyProblem, isMediaKey } from '../../../shared/hotkey'
import { makeStyles } from './styles'
import { Keycaps, SectionHeader } from './controls'

/** Same rule as isHoldSupported() in main/dictation/overlayHint.ts. */
export const HOLD_WORKS = !/linux/i.test(navigator.platform)
const NO_HOLD = 'Hold to talk does not work with a media key, because the app is not told when you let go of it. Press it, speak, press it again to transcribe.'
/** Only Ctrl, Alt, Shift or Cmd/Win came through for this long. */
const ONLY_MODIFIERS_MS = 1000

type HotkeyField = 'dictation' | 'send' | 'command' | 'output'

/** Hotkey recorder row — Keycaps + Change/Cancel + clear ×, per
 * docs/design/wz-tabs.jsx's HotkeyRecorderField. Key-capture itself lives in
 * HotkeysTab's window-level listener (unchanged); this only renders it and
 * exposes Change (start) / Cancel (abort) / × (clear) as buttons instead of
 * a fake readonly text input. */
function HotkeyInput({
  label,
  value,
  works,
  placeholder,
  isRecording,
  liveKeys,
  onStartRecording,
  onCancelRecording,
  onClear,
  theme,
  first,
  problem
}: {
  label: string
  value: string
  /** What is used when nothing was chosen. */
  works?: string
  placeholder: string
  isRecording: boolean
  liveKeys: string
  onStartRecording: () => void
  onCancelRecording: () => void
  onClear: () => void
  theme: Theme
  first?: boolean
  /** Shown right under the label: refused keys, or a saved hotkey that does not work. */
  problem?: string | null
}): ReactElement {
  return (
    <div style={{
      display: 'flex',
      flexWrap: 'wrap', // with big text in a narrow window the keys go below the name
      alignItems: 'center',
      gap: '6px 12px',
      padding: '10px 0',
      borderTop: first ? 'none' : `1px solid ${theme.border}`
    }}>
      <div style={{ flex: '1 1 76px', minWidth: 0 }}>
        <div style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>{label}</div>
        {!value && !isRecording && placeholder && (
          <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>{placeholder}</div>
        )}
        {problem && <div role="alert" style={{ fontSize: '12.5px', color: theme.danger, marginTop: '4px' }}>{problem}</div>}
      </div>

      {isRecording ? (
        <span style={{
          fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', fontWeight: 600,
          color: theme.accent, whiteSpace: 'nowrap'
        }} role="status">
          {liveKeys || 'Press keys…'}
        </span>
      ) : (
        <Keycaps combo={value || works || ''} theme={theme} />
      )}

      <button
        aria-label={`${isRecording ? 'Cancel' : 'Change'} ${label}`}
        onClick={isRecording ? onCancelRecording : onStartRecording}
        style={{
          background: isRecording ? theme.accent : theme.inputBg,
          border: `1px solid ${isRecording ? theme.accent : theme.border}`,
          borderRadius: '8px',
          padding: '6px 13px',
          fontSize: '12px',
          fontWeight: 600,
          color: isRecording ? theme.accentInk : theme.textSecondary,
          cursor: 'pointer',
          fontFamily: 'var(--wsp-font-sans)',
          flexShrink: 0,
          transition: 'background 0.15s, color 0.15s, border-color 0.15s'
        }}
      >
        {isRecording ? 'Cancel' : 'Change'}
      </button>

      {value && !isRecording && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onClear()
          }}
          style={{
            background: theme.bgTertiary,
            border: `1px solid ${theme.border}`,
            borderRadius: '8px',
            width: '30px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            color: theme.textMuted,
            fontSize: '15px',
            fontFamily: 'var(--wsp-font-sans)',
            flexShrink: 0,
            transition: 'color 0.15s, border-color 0.15s'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = theme.text
            e.currentTarget.style.borderColor = theme.accent
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = theme.textMuted
            e.currentTarget.style.borderColor = theme.border
          }}
          title="Clear hotkey"
          aria-label={`Clear ${label}`}
        >
          ×
        </button>
      )}
    </div>
  )
}

const LABELS: Record<HotkeyField, string> = {
  dictation: 'Dictation Hotkey', send: 'Dictate & Send Hotkey', command: 'Command Mode Hotkey', output: 'Output Recording Hotkey'
}
type HotkeyStatus = Awaited<ReturnType<Window['api']['settings']['hotkeyStatus']>>

/** What is wrong with a saved hotkey, or null. `others` are the other hotkeys, by label. */
export function hotkeyTrouble(st: { wanted: string; active: string | null } | undefined, saved: string, others?: Record<string, string>): string | null {
  // Null while the main process still works on an older value.
  const instead = st?.wanted === saved && st.active && st.active !== saved ? `${st.active} works instead.` : null
  if (blocksTyping(saved)) return `${saved} is switched off, because it could not be typed in any other program. ${instead ?? 'Choose another one.'}`
  if (st?.wanted === saved && st.active !== saved) return `${saved} is used by another program. ${instead ?? 'It does nothing here.'}`
  return hotkeyProblem(saved, others)
}

export function HotkeysTab({
  dictationHotkey, setDictationHotkey,
  dictateAndSendHotkey, setDictateAndSendHotkey,
  commandHotkey, setCommandHotkey,
  hotkeyMode, setHotkeyMode,
  outputRecordingHotkey, setOutputRecordingHotkey,
  status,
  s, theme
}: {
  dictationHotkey: string
  setDictationHotkey: (v: string) => void
  dictateAndSendHotkey: string
  setDictateAndSendHotkey: (v: string) => void
  commandHotkey: string
  setCommandHotkey: (v: string) => void
  hotkeyMode: 'toggle' | 'hold'
  setHotkeyMode: (v: 'toggle' | 'hold') => void
  outputRecordingHotkey: string
  setOutputRecordingHotkey: (v: string) => void
  /** What the main process could register; null until known. */
  status: HotkeyStatus | null
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(null)
  const [liveKeys, setLiveKeys] = useState('')
  /** Why the last combination was refused. */
  const [refused, setRefused] = useState('')
  const saved: Record<HotkeyField, string> = {
    dictation: dictationHotkey || 'Ctrl+Shift+Space', send: dictateAndSendHotkey, command: commandHotkey, output: outputRecordingHotkey
  }
  const others = (field: HotkeyField): Record<string, string> =>
    Object.fromEntries((Object.keys(LABELS) as HotkeyField[]).filter((f) => f !== field).map((f) => [LABELS[f], saved[f]]))
  const othersRef = useRef(others)
  othersRef.current = others
  const mediaKey = isMediaKey(status?.dictation?.active ?? saved.dictation)
  const holdHint = [
    !mediaKey && 'Hold the hotkey while speaking, release to transcribe.',
    (mediaKey || isMediaKey(saved.send)) && NO_HOLD
  ].filter(Boolean).join(' ')
  const problemOf = (field: HotkeyField): string | null => {
    if (recordingField === field) return refused || null
    if (!saved[field]) return null
    return hotkeyTrouble(status?.[field], saved[field], others(field))
  }
  // Global hotkeys are switched off while a new one is being recorded. Leaving
  // the tab in the middle must switch them back on, or dictation stays dead.
  const pausedRef = useRef(false)
  useEffect(() => () => {
    if (!pausedRef.current) return
    pausedRef.current = false
    window.api.settings.resumeHotkeys()
  }, [])

  const startRecording = useCallback((field: HotkeyField) => {
    pausedRef.current = true
    window.api.settings.pauseHotkeys()
    setRecordingField(field)
    setLiveKeys('')
    setRefused('')
  }, [])

  const stopRecording = useCallback((combo?: string) => {
    if (combo !== undefined && recordingField) {
      const setter = recordingField === 'dictation'
        ? setDictationHotkey
        : recordingField === 'send'
          ? setDictateAndSendHotkey
          : recordingField === 'command'
            ? setCommandHotkey
            : setOutputRecordingHotkey
      setter(combo)
    }
    setRecordingField(null)
    setLiveKeys('')
    setRefused('')
    pausedRef.current = false
    window.api.settings.resumeHotkeys()
  }, [recordingField, setDictationHotkey, setDictateAndSendHotkey, setCommandHotkey, setOutputRecordingHotkey])

  // Not one that listens anew whenever the page is drawn: it would forget the keys that are held down.
  const stopRef = useRef(stopRecording)
  stopRef.current = stopRecording
  useEffect(() => {
    if (!recordingField) return

    const modifierKeys = new Set(['Control', 'Alt', 'Shift', 'Meta'])
    /** Physical key -> name. Releasing Shift first changes e.key ("A" becomes "a"), but not e.code. */
    const pressed = new Map<string, string>()
    const held = (name: string): boolean => [...pressed.values()].includes(name)
    let bestCombo = ''
    let waiting: ReturnType<typeof setTimeout> | undefined
    /** The other program may have got the releases too, so what counts as held has to be checked. */
    let doubtful = false
    const onlyModifiers = (combo: string): boolean => !!combo && combo.split('+').every((k) => /^(Ctrl|Alt|Shift|Meta)$/.test(k))
    const onlyArrived = (combo: string): string =>
      `Only ${combo} arrived. If you pressed another key with it, another program is using that combination. Choose a different one.`
    /** A combination that another program uses never arrives here; only its Ctrl or Alt does. */
    const watchModifiers = (combo: string): void => {
      clearTimeout(waiting)
      if (!onlyModifiers(combo)) return
      waiting = setTimeout(() => {
        doubtful = true
        setRefused(onlyArrived(combo))
      }, ONLY_MODIFIERS_MS)
    }

    function toAccelerator(key: string): string {
      if (key === ' ') return 'Space'
      if (key === '+') return 'Plus'
      if (key === 'ArrowUp') return 'Up'
      if (key === 'ArrowDown') return 'Down'
      if (key === 'ArrowLeft') return 'Left'
      if (key === 'ArrowRight') return 'Right'
      if (key.startsWith('F') && key.length >= 2 && !isNaN(Number(key.slice(1)))) return key
      if (key === 'Enter') return 'Enter'
      if (key === 'Tab') return 'Tab'
      if (key === 'Backspace') return 'Backspace'
      if (key === 'Delete') return 'Delete'
      if (key === 'Insert') return 'Insert'
      if (key === 'Home') return 'Home'
      if (key === 'End') return 'End'
      if (key === 'PageUp') return 'PageUp'
      if (key === 'PageDown') return 'PageDown'
      if (key === 'PrintScreen') return 'PrintScreen'
      if (key === 'ScrollLock') return 'ScrollLock'
      if (key === 'Pause') return 'Pause'
      if (key === 'NumLock') return 'numlk'
      if (key === 'MediaTrackNext') return 'MediaNextTrack'
      if (key === 'MediaTrackPrevious') return 'MediaPreviousTrack'
      if (key.length === 1) return key.toUpperCase()
      return key
    }

    function buildCombo(): string {
      const parts: string[] = []
      if (held('Control')) parts.push('Ctrl')
      if (held('Alt')) parts.push('Alt')
      if (held('Shift')) parts.push('Shift')
      if (held('Meta')) parts.push('Meta')
      for (const k of pressed.values()) {
        if (!modifierKeys.has(k)) parts.push(toAccelerator(k))
      }
      return parts.join('+')
    }

    function handleKeyDown(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()
      // A key that is still held repeats after Ctrl was let go, and would leave "F8" of Ctrl+F8.
      if (e.repeat) return

      if (e.key === 'Escape' && pressed.size === 0) {
        stopRef.current()
        return
      }

      if (doubtful) {
        doubtful = false
        for (const [code, name] of pressed) {
          if ((name === 'Control' && !e.ctrlKey) || (name === 'Alt' && !e.altKey) || (name === 'Shift' && !e.shiftKey) || (name === 'Meta' && !e.metaKey)) pressed.delete(code)
        }
      }

      // The key's own letter or digit, not what Shift or AltGr turns it into.
      const plain = e.key.length === 1 && !/^[a-z0-9]$/i.test(e.key) ? e.code.match(/^(?:Key|Digit)(.)$/)?.[1] : undefined
      // Shift held before Alt makes Linux call Alt "Meta". The physical key does not lie.
      const modifier = e.key === 'AltGraph' ? undefined : e.code?.match(/^(Control|Alt|Shift|Meta)(?:Left|Right)$/)?.[1]
      pressed.set(e.code || e.key, modifier ?? plain ?? e.key)
      const combo = buildCombo()
      if (combo !== bestCombo) {
        setRefused('')
        watchModifiers(combo)
      }
      bestCombo = combo
      setLiveKeys(bestCombo)
    }

    function handleKeyUp(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()

      pressed.delete(e.code || e.key)

      if (pressed.size === 0 && bestCombo) {
        clearTimeout(waiting)
        // All keys released — finalize
        const problem = hotkeyProblem(bestCombo, othersRef.current(recordingField!))
        if (!problem) stopRef.current(bestCombo)
        else {
          // Most people let go before the hint could come, and it must not be replaced once it is there.
          setRefused(onlyModifiers(bestCombo) ? onlyArrived(bestCombo) : problem)
          setLiveKeys('')
          bestCombo = ''
        }
      }
    }

    // The window lost focus: the releases will never arrive.
    const forget = (): void => { pressed.clear(); bestCombo = ''; setLiveKeys('') } // the hint about the modifiers may still come
    const stopMedia = window.api.settings.onMediaKey?.((key) => {
      const problem = hotkeyProblem(key, othersRef.current(recordingField))
      if (problem) setRefused(problem)
      else stopRef.current(key)
    })
    window.addEventListener('blur', forget)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keyup', handleKeyUp, true)
    return () => {
      clearTimeout(waiting)
      stopMedia?.()
      window.removeEventListener('blur', forget)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keyup', handleKeyUp, true)
    }
  }, [recordingField])

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Keyboard Shortcuts" s={s} theme={theme} />

        <HotkeyInput
          label={LABELS.dictation}
          problem={problemOf('dictation')}
          value={dictationHotkey}
          works={saved.dictation}
          placeholder="The default"
          isRecording={recordingField === 'dictation'}
          liveKeys={recordingField === 'dictation' ? liveKeys : ''}
          onStartRecording={() => startRecording('dictation')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictationHotkey('')}
          theme={theme}
          first
        />
        {status?.dictation.backup && (
          <span style={s.hint}>
            {status.dictation.backup} does the same. Some headsets stop sending their button while their microphone is on.
          </span>
        )}

        <div style={{ marginTop: '10px', marginBottom: '6px' }}>
          {HOLD_WORKS ? (
            <>
              <label htmlFor="hotkey-mode" style={s.label}>Dictation Hotkey Mode</label>
              <select id="hotkey-mode"
                value={hotkeyMode}
                onChange={(e) => setHotkeyMode(e.target.value === 'hold' ? 'hold' : 'toggle')}
                style={s.select}
              >
                <option value="toggle">Toggle (press to start, press again to stop)</option>
                <option value="hold">Hold to talk</option>
              </select>
              <span style={s.hint}>{hotkeyMode === 'hold' ? holdHint : 'Press the hotkey, speak, press it again to transcribe.'}</span>
            </>
          ) : (
            <span style={s.hint}>Press the hotkey, speak, press it again to transcribe. Hold to talk does not exist on Linux, because the app is not told there when you let go of the key.</span>
          )}
        </div>

        <HotkeyInput
          label={LABELS.send}
          problem={problemOf('send')}
          value={dictateAndSendHotkey}
          placeholder="Like dictation, then presses Enter"
          isRecording={recordingField === 'send'}
          liveKeys={recordingField === 'send' ? liveKeys : ''}
          onStartRecording={() => startRecording('send')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictateAndSendHotkey('')}
          theme={theme}
        />

        <HotkeyInput
          label={LABELS.command}
          problem={problemOf('command')}
          value={commandHotkey}
          placeholder="Speak an instruction, and the copied text is rewritten"
          isRecording={recordingField === 'command'}
          liveKeys={recordingField === 'command' ? liveKeys : ''}
          onStartRecording={() => startRecording('command')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setCommandHotkey('')}
          theme={theme}
        />

        <HotkeyInput
          label={LABELS.output}
          problem={problemOf('output')}
          value={outputRecordingHotkey}
          placeholder="Records what the computer plays, such as a call, and pastes the text"
          isRecording={recordingField === 'output'}
          liveKeys={recordingField === 'output' ? liveKeys : ''}
          onStartRecording={() => startRecording('output')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setOutputRecordingHotkey('')}
          theme={theme}
        />

        <span style={{ ...s.hint, marginTop: '16px', display: 'block' }}>
          Click Change to record a hotkey. Press and release keys to set. Escape or Cancel to abort.
        </span>
      </div>
    </>
  )
}
