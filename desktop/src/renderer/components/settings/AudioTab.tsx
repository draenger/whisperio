import { useState, useEffect, type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { DELETE_AFTER_DAYS } from '../../../shared/retention'
import { makeStyles } from './styles'
import { ToggleRow, SectionHeader } from './controls'

export interface MediaDeviceOption {
  deviceId: string
  label: string
}

export function AudioTab({
  inputDeviceId, setInputDeviceId,
  saveRecordings, setSaveRecordings,
  keepText, setKeepText,
  deleteAfterDays, setDeleteAfterDays,
  deleteAfterWhat, setDeleteAfterWhat,
  recordingSounds, setRecordingSounds,
  silenceGate, setSilenceGate,
  silenceGateThresholdDbfs, setSilenceGateThresholdDbfs,
  trimSilence, setTrimSilence,
  inputDevices, onShowDeviceNames, noMicrophone,
  s, theme
}: {
  inputDeviceId: string
  setInputDeviceId: (v: string) => void
  recordingSounds: boolean
  setRecordingSounds: (v: boolean) => void
  saveRecordings: boolean
  setSaveRecordings: (v: boolean) => void
  keepText: boolean
  setKeepText: (v: boolean) => void
  deleteAfterDays: number
  setDeleteAfterDays: (v: number) => void
  deleteAfterWhat: 'audio' | 'all'
  setDeleteAfterWhat: (v: 'audio' | 'all') => void
  silenceGate: boolean
  setSilenceGate: (v: boolean) => void
  silenceGateThresholdDbfs: number
  setSilenceGateThresholdDbfs: (v: number) => void
  trimSilence: boolean
  setTrimSilence: (v: boolean) => void
  inputDevices: MediaDeviceOption[]
  /** Set only when the system hides the names until access is granted. */
  onShowDeviceNames?: () => void
  noMicrophone: boolean
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [recordingCount, setRecordingCount] = useState<number | null>(null)

  useEffect(() => {
    window.api.recordings.list().then((list) => setRecordingCount(list.length))
  }, [])

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Input Device (Microphone)" s={s} theme={theme} />
        <select
          aria-label="Input device"
          value={inputDeviceId}
          onChange={(e) => setInputDeviceId(e.target.value)}
          style={s.select}
        >
          <option value="">System Default</option>
          {inputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
          ))}
        </select>
        {noMicrophone && (
          <span role="alert" style={{ ...s.hint, color: theme.danger }}>
            No microphone found. Connect one, or allow Whisperio to use it in the privacy settings of your system.
          </span>
        )}
        {onShowDeviceNames && (
          <button type="button" onClick={onShowDeviceNames} style={{ ...s.button, marginTop: 8 }}>
            Allow microphone access to see device names
          </button>
        )}
      </div>

      <div style={s.card}>
        <SectionHeader title="Recording" s={s} theme={theme} />
        <ToggleRow
          label="Save recordings to disk"
          description="Keep the audio of dictations for playback and reprocessing. Conversations are always saved."
          checked={saveRecordings}
          onChange={setSaveRecordings}
          theme={theme}
        />
        {!saveRecordings && (
          <ToggleRow
            label="Keep the text without the audio"
            description="The text of every dictation goes into Recordings. Its audio is never written there. A dictation that fails cannot be tried again."
            checked={keepText}
            onChange={setKeepText}
            theme={theme}
          />
        )}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', padding: '8px 0 4px' }}>
          <label htmlFor="delete-after" style={{ fontSize: '14px', color: theme.text }}>Delete old recordings</label>
          <select id="delete-after" value={deleteAfterDays} onChange={(e) => setDeleteAfterDays(Number(e.target.value))} style={{ ...s.select, width: 'auto' }}>
            {DELETE_AFTER_DAYS.map((d) => <option key={d} value={d}>{d === 0 ? 'Never' : d === 365 ? 'After a year' : `After ${d} days`}</option>)}
          </select>
          {deleteAfterDays > 0 && (
            <select aria-label="What is deleted" value={deleteAfterWhat} onChange={(e) => setDeleteAfterWhat(e.target.value === 'all' ? 'all' : 'audio')} style={{ ...s.select, width: 'auto' }}>
              <option value="audio">Only the audio, the text stays</option>
              <option value="all">The audio and the text</option>
            </select>
          )}
        </div>
        {deleteAfterDays > 0 && (
          <span style={s.hint}>
            {deleteAfterWhat === 'all' ? 'Recordings, conversations included,' : 'The audio of recordings that have a text, conversations included,'} will be deleted for good
            when they are older than {deleteAfterDays} days. It starts the next time Whisperio starts, so you can still change it. The notepad stays.
          </span>
        )}
        <ToggleRow
          label="Sound when the recording bar is hidden"
          description="A quiet tone at the start and end of a recording while a full-screen game or film covers the bar. On Linux with every recording."
          checked={recordingSounds}
          onChange={setRecordingSounds}
          theme={theme}
        />
        <ToggleRow
          label="Skip silent recordings (don't send audio with no speech)"
          description="Saves cost and avoids made-up text on silent audio. Acts only when 'Save recordings to disk' is on, so a skipped clip is never lost."
          checked={silenceGate}
          onChange={setSilenceGate}
          theme={theme}
        />
        {silenceGate && (
          <div style={{ padding: '4px 0 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="range"
                min={-70}
                max={-30}
                step={1}
                value={silenceGateThresholdDbfs}
                onChange={(e) => setSilenceGateThresholdDbfs(Math.min(-30, Math.max(-70, Number(e.target.value))))}
                aria-label="Silence gate threshold (dBFS)"
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: '12px', color: theme.textMuted, minWidth: '64px', textAlign: 'right' }}>
                {silenceGateThresholdDbfs} dBFS
              </span>
            </div>
            <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>
              Lower = more sensitive to quiet speech
            </div>
          </div>
        )}
        <ToggleRow
          label="Trim long silence at start/end before sending"
          description="When 1 s or more of silence is cut, sends the shorter audio as 16 kHz WAV, but only when that file is smaller than the original and within the provider size limit (otherwise the original is sent). The saved recording stays untouched"
          checked={trimSilence}
          onChange={setTrimSilence}
          theme={theme}
        />
        {recordingCount !== null && recordingCount > 0 && (
          <button
            onClick={() => window.api.recordings.openWindow()}
            style={{
              background: 'transparent',
              border: `1px solid ${theme.border}`,
              borderRadius: '8px',
              padding: '8px 14px',
              fontSize: '13px',
              color: theme.accent,
              cursor: 'pointer',
              fontFamily: 'var(--wsp-font-sans)',
              fontWeight: 500,
              marginTop: '4px',
              transition: 'border-color 0.2s, background 0.2s'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = theme.accent
              e.currentTarget.style.background = tint(theme.accent, 8)
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = theme.border
              e.currentTarget.style.background = 'transparent'
            }}
          >
            {recordingCount} recording{recordingCount !== 1 ? 's' : ''} saved — View all
          </button>
        )}
      </div>
    </>
  )
}
