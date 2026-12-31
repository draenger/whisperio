import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { type Theme } from '../../theme'
import { isSafeHotkey } from '../../../shared/hotkey'
import { makeStyles } from './styles'
import { Keycaps, SectionHeader } from './controls'

type HotkeyField = 'dictation' | 'send' | 'command' | 'output'

/** Hotkey recorder row — Keycaps + Change/Cancel + clear ×, per
 * docs/design/wz-tabs.jsx's HotkeyRecorderField. Key-capture itself lives in
 * HotkeysTab's window-level listener (unchanged); this only renders it and
 * exposes Change (start) / Cancel (abort) / × (clear) as buttons instead of
 * a fake readonly text input. */
function HotkeyInput({
  label,
  value,
  placeholder,
  isRecording,
  liveKeys,
  onStartRecording,
  onCancelRecording,
  onClear,
  theme,
  first
}: {
  label: string
  value: string
  placeholder: string
  isRecording: boolean
  liveKeys: string
  onStartRecording: () => void
  onCancelRecording: () => void
  onClear: () => void
  theme: Theme
  first?: boolean
}): ReactElement {
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '10px 0',
      borderTop: first ? 'none' : `1px solid ${theme.border}`
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>{label}</div>
        {!value && !isRecording && placeholder && (
          <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>{placeholder}</div>
        )}
      </div>

      {isRecording ? (
        <span style={{
          fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', fontWeight: 600,
          color: theme.accent, whiteSpace: 'nowrap'
        }} role="status">
          {liveKeys || 'Press keys…'}
        </span>
      ) : (
        <Keycaps combo={value} theme={theme} />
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

export function HotkeysTab({
  dictationHotkey, setDictationHotkey,
  dictateAndSendHotkey, setDictateAndSendHotkey,
  commandHotkey, setCommandHotkey,
  hotkeyMode, setHotkeyMode,
  outputRecordingHotkey, setOutputRecordingHotkey,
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
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(null)
  const [liveKeys, setLiveKeys] = useState('')
  /** The last combination that would have blocked ordinary typing. */
  const [refused, setRefused] = useState('')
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

  useEffect(() => {
    if (!recordingField) return

    const modifierKeys = new Set(['Control', 'Alt', 'Shift', 'Meta'])
    const pressed = new Set<string>()
    let bestCombo = ''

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
      if (key.length === 1) return key.toUpperCase()
      return key
    }

    function buildCombo(): string {
      const parts: string[] = []
      if (pressed.has('Control')) parts.push('Ctrl')
      if (pressed.has('Alt')) parts.push('Alt')
      if (pressed.has('Shift')) parts.push('Shift')
      if (pressed.has('Meta')) parts.push('Meta')
      for (const k of pressed) {
        if (!modifierKeys.has(k)) parts.push(toAccelerator(k))
      }
      return parts.join('+')
    }

    function handleKeyDown(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()

      if (e.key === 'Escape' && pressed.size === 0) {
        stopRecording()
        return
      }

      pressed.add(modifierKeys.has(e.key) ? e.key : e.key)
      bestCombo = buildCombo()
      setLiveKeys(bestCombo)
    }

    function handleKeyUp(e: KeyboardEvent): void {
      e.preventDefault()
      e.stopPropagation()

      pressed.delete(e.key)

      if (pressed.size === 0 && bestCombo) {
        // All keys released — finalize
        if (isSafeHotkey(bestCombo)) stopRecording(bestCombo)
        else {
          setRefused(bestCombo)
          setLiveKeys('')
          bestCombo = ''
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keyup', handleKeyUp, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keyup', handleKeyUp, true)
    }
  }, [recordingField, stopRecording])

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Keyboard Shortcuts" s={s} theme={theme} />

        <HotkeyInput
          label="Dictation Hotkey"
          value={dictationHotkey}
          placeholder="Ctrl+Shift+Space (default)"
          isRecording={recordingField === 'dictation'}
          liveKeys={recordingField === 'dictation' ? liveKeys : ''}
          onStartRecording={() => startRecording('dictation')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictationHotkey('')}
          theme={theme}
          first
        />

        <div style={{ marginTop: '10px', marginBottom: '6px' }}>
          <label htmlFor="hotkey-mode" style={s.label}>Dictation Hotkey Mode</label>
          <select id="hotkey-mode"
            value={hotkeyMode}
            onChange={(e) => setHotkeyMode(e.target.value === 'hold' ? 'hold' : 'toggle')}
            style={s.select}
          >
            <option value="toggle">Toggle (press to start, press again to stop)</option>
            <option value="hold">Hold to talk</option>
          </select>
          <span style={s.hint}>{hotkeyMode === 'hold' ? 'Hold the hotkey while speaking, release to transcribe.' : 'Press the hotkey, speak, press it again to transcribe.'}</span>
        </div>

        <HotkeyInput
          label="Dictate & Send Hotkey"
          value={dictateAndSendHotkey}
          placeholder=""
          isRecording={recordingField === 'send'}
          liveKeys={recordingField === 'send' ? liveKeys : ''}
          onStartRecording={() => startRecording('send')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setDictateAndSendHotkey('')}
          theme={theme}
        />

        <HotkeyInput
          label="Command Mode Hotkey"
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
          label="Output Recording Hotkey"
          value={outputRecordingHotkey}
          placeholder=""
          isRecording={recordingField === 'output'}
          liveKeys={recordingField === 'output' ? liveKeys : ''}
          onStartRecording={() => startRecording('output')}
          onCancelRecording={() => stopRecording()}
          onClear={() => setOutputRecordingHotkey('')}
          theme={theme}
        />

        {refused && (
          <div role="alert" style={{ marginTop: '12px', fontSize: '12.5px', color: theme.danger }}>
            {refused} would stop working in every other program. Add Ctrl, Alt or {navigator.platform.startsWith('Mac') ? 'Cmd' : 'Win'}, or use a function key.
          </div>
        )}
        <span style={{ ...s.hint, marginTop: '16px', display: 'block' }}>
          Click Change to record a hotkey. Press and release keys to set. Escape or Cancel to abort.
        </span>
      </div>
    </>
  )
}
