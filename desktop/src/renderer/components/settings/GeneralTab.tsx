import { type ReactElement } from 'react'
import { useTheme as useThemeHook } from '../../ThemeContext'
import { type Theme, type ThemeChoice, tint, ACCENTS, ACCENT_ORDER, ACCENT_LABELS } from '../../theme'
import { TEXT_SIZES } from '../../../shared/textSize'
import { makeStyles } from './styles'
import { Keycaps, Segmented, ToggleRow, SectionHeader } from './controls'

/** Right after the first provider was set up: a field to try the hotkey in. */
export function TryItCard({ hotkey, hold, noMicrophone, onDone, s, theme }: {
  /** Null when no hotkey works. */
  hotkey: string | null
  hold: boolean
  noMicrophone: boolean
  onDone: () => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  return (
    <div style={{ ...s.card, borderColor: tint(theme.accent, 33) }} role="status">
      <SectionHeader title="Try it now" s={s} theme={theme} />
      <div style={{ fontSize: '13px', lineHeight: 1.6, color: theme.textSecondary }}>
        {hotkey ? (
          <>
            Click in the field, {hold ? 'hold' : 'press'}{' '}
            <span style={{ display: 'inline-flex', gap: '4px', verticalAlign: 'middle' }}><Keycaps combo={hotkey} theme={theme} /></span>
            {hold ? ', say a sentence, and let go.' : ', say a sentence, and press it again.'}
          </>
        ) : 'Choose a hotkey in Hotkeys first: none works at the moment.'}
      </div>
      {noMicrophone && <span style={{ ...s.hint, color: theme.danger }}>No microphone found. Connect one first.</span>}
      <textarea aria-label="Your first dictation" rows={2} style={s.textarea} />
      <button onClick={onDone} style={{ ...s.button, alignSelf: 'flex-start' }}>Done</button>
    </div>
  )
}

/* ─── Tab: General ─── */

/* Theme mode picker (Segmented, per docs/design/wz-parts.jsx). Module-level
   so the array identity is stable across renders. */

const THEME_MODE_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' }
]

export function GeneralTab({
  launchAtStartup,
  notStarted,
  startupAsked = true,
  oldCommandHotkey = false,
  onOldCommandHotkey,
  setLaunchAtStartup,
  checkForUpdates,
  setCheckForUpdates,
  restoreClipboard,
  lockTargetWindow,
  setLockTargetWindow,
  dictateAlwaysSends,
  setDictateAlwaysSends,
  livePaste,
  setLivePaste,
  setRestoreClipboard,
  clipboardRestoreDelayMs,
  setClipboardRestoreDelayMs,
  allowUrlControl,
  setAllowUrlControl,
  allowUrlStart,
  setAllowUrlStart,
  s,
  theme
}: {
  launchAtStartup: boolean
  /** The switch is on, and Windows says no. */
  notStarted?: boolean
  /** False until the person has decided; then the question is shown. */
  startupAsked?: boolean
  /** An earlier version gave Ctrl+Shift+C to Command Mode, and the person has not decided about it yet. */
  oldCommandHotkey?: boolean
  onOldCommandHotkey?: (keep: boolean) => void
  setLaunchAtStartup: (v: boolean) => void
  checkForUpdates: boolean
  setCheckForUpdates: (v: boolean) => void
  restoreClipboard: boolean
  lockTargetWindow: boolean
  setLockTargetWindow: (v: boolean) => void
  dictateAlwaysSends: boolean
  setDictateAlwaysSends: (v: boolean) => void
  livePaste: boolean
  setLivePaste: (v: boolean) => void
  setRestoreClipboard: (v: boolean) => void
  clipboardRestoreDelayMs: number
  setClipboardRestoreDelayMs: (v: number) => void
  allowUrlControl: boolean
  setAllowUrlControl: (v: boolean) => void
  allowUrlStart: boolean
  setAllowUrlStart: (v: boolean) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const { choice, setMode, accent, setAccent, textSize, setTextSize } = useThemeHook()

  return (
    <>
      {!startupAsked && (
        <div style={{ ...s.card, borderColor: tint(theme.accent, 33) }} role="group" aria-labelledby="startup-question">
          <div id="startup-question" style={{ fontSize: 14, fontWeight: 600, color: theme.text }}>Start Whisperio when you log in?</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: theme.textSecondary }}>
            It then waits in the background, so the hotkey always works. It does not listen until you press it. You can change this below.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => setLaunchAtStartup(true)} style={s.button}>Yes, start it</button>
            <button onClick={() => setLaunchAtStartup(false)} style={s.button}>No</button>
          </div>
        </div>
      )}
      {oldCommandHotkey && (
        <div style={{ ...s.card, borderColor: tint(theme.accent, 33) }} role="group" aria-labelledby="command-hotkey-question">
          <div id="command-hotkey-question" style={{ fontSize: 14, fontWeight: 600, color: theme.text }}>Do you use Ctrl+Shift+C for Command Mode?</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: theme.textSecondary }}>
            An earlier version of Whisperio set this hotkey. While Whisperio runs, other programs do not get it, and in most terminals it
            is the key for copying. You can choose another one in Hotkeys.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => onOldCommandHotkey?.(false)} style={s.button}>Remove it</button>
            <button onClick={() => onOldCommandHotkey?.(true)} style={s.button}>Keep it</button>
          </div>
        </div>
      )}
      <div style={s.card}>
        <SectionHeader title="Startup" s={s} theme={theme} />
        <ToggleRow
          label="Start with the computer"
          description="Whisperio starts in the background when you log in"
          checked={launchAtStartup}
          onChange={setLaunchAtStartup}
          theme={theme}
        />
        {notStarted && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingBottom: 10 }}>
            <span role="alert" style={{ ...s.hint, color: theme.danger }}>
              The automatic start is switched off in Windows, so Whisperio does not start when you log in. Only you can switch it on there.
            </span>
            <button onClick={() => { void window.api.settings.openStartupApps() }} style={s.button}>Open Windows settings</button>
          </div>
        )}
        <ToggleRow
          label="Check for updates"
          description="Asks GitHub from time to time whether there is a newer version."
          checked={checkForUpdates}
          onChange={setCheckForUpdates}
          theme={theme}
        />
        <ToggleRow
          label="Allow control via whisperio:// links"
          description="For tools such as Stream Deck: links can stop or cancel a recording. Warning: any website or app can open them."
          checked={allowUrlControl}
          onChange={setAllowUrlControl}
          theme={theme}
        />
        {allowUrlControl && (
          <ToggleRow
            label="Also allow links to start recording"
            description="A link can then turn on the microphone, but not while the screen is locked. Links can never press Enter for you."
            checked={allowUrlStart}
            onChange={setAllowUrlStart}
            theme={theme}
          />
        )}
      </div>

      <div style={s.card}>
        <SectionHeader title="Pasting" s={s} theme={theme} />
        {/Win/i.test(navigator.platform) && (
          <>
            <ToggleRow
              label="Paste into the window where I started"
              description="Even if you go to another window while you speak. If it is closed, the text stays on the clipboard."
              checked={lockTargetWindow}
              onChange={setLockTargetWindow}
              theme={theme}
            />
            {!lockTargetWindow && (
              <div style={{ fontSize: '12px', color: theme.text, padding: '0 0 10px' }}>
                Tip: turn this on, and your text never lands in the wrong window.
              </div>
            )}
            <ToggleRow
              label="Always press Enter after pasting"
              description="Warning: a chat sends the message before you can read it, and a terminal runs it. Only for the dictation hotkey, in the window where you started."
              checked={dictateAlwaysSends}
              onChange={setDictateAlwaysSends}
              theme={theme}
            />
            <ToggleRow
              label="Paste while I speak"
              description="After each pause of about a second, what you have said so far is pasted in the window where you started. While you are in another window the text waits. Not with Hold to talk."
              checked={livePaste}
              onChange={setLivePaste}
              theme={theme}
            />
            {livePaste && (
              <div style={{ fontSize: '12px', color: theme.textMuted, padding: '0 0 10px' }}>
                Your provider gets many short recordings instead of one. Some charge a minimum for each, and the text can have more mistakes around the
                pauses. Esc stops, and what is pasted stays. With automatic cleanup each part is cleaned up on its own.
              </div>
            )}
          </>
        )}
        <ToggleRow
          label="Restore my previous clipboard after pasting"
          description="Text and images you copied before come back, unless you copy something new. Copied files do not."
          checked={restoreClipboard}
          onChange={setRestoreClipboard}
          theme={theme}
        />
        {restoreClipboard && (
          <div style={{ padding: '4px 0 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <input
                type="range"
                min={300}
                max={3000}
                step={100}
                value={clipboardRestoreDelayMs}
                onChange={(e) => setClipboardRestoreDelayMs(Math.min(3000, Math.max(300, Number(e.target.value))))}
                aria-label="Clipboard restore delay (ms)"
                style={{ flex: 1 }}
              />
              <span style={{ fontSize: '12px', color: theme.textMuted, minWidth: '64px', textAlign: 'right' }}>
                {clipboardRestoreDelayMs} ms
              </span>
            </div>
            <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>
              How long to wait. Choose more if a slow program pastes the old text.
            </div>
          </div>
        )}
      </div>

      <div style={s.card}>
        <SectionHeader title="Appearance" s={s} theme={theme} />
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
          <div style={{ flex: 1, minWidth: 120 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: theme.text }}>Theme</div>
            <div style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
              {choice === 'system' ? 'Light or dark, like the rest of your system' : choice === 'light' ? 'Always light' : 'Always dark'}
            </div>
          </div>
          <Segmented options={THEME_MODE_OPTIONS} value={choice} onChange={setMode} theme={theme} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, paddingTop: 16, marginTop: 14, borderTop: `1px solid ${theme.border}` }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: theme.text }}>Text size</div>
            <div style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>In Settings and Recordings. Also with {/Mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl'} and +, - or 0.</div>
          </div>
          <Segmented options={TEXT_SIZES.map((n) => ({ value: String(n), label: `${n}%` }))} value={String(textSize)} onChange={(v) => setTextSize(Number(v))} theme={theme} />
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 14,
            paddingTop: 16,
            marginTop: 14,
            borderTop: `1px solid ${theme.border}`
          }}
        >
          <div style={{ flex: 1, minWidth: 90 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: theme.text }}>Accent color</div>
            <div style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
              {ACCENT_LABELS[accent]}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {ACCENT_ORDER.map((key) => (
              <button
                key={key}
                onClick={() => setAccent(key)}
                title={ACCENT_LABELS[key]}
                aria-label={ACCENT_LABELS[key]}
                aria-pressed={accent === key}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: '50%',
                  cursor: 'pointer',
                  padding: 0,
                  background: ACCENTS[key].base,
                  border: `2px solid ${accent === key ? theme.text : 'transparent'}`,
                  boxShadow: accent === key ? `0 0 0 2px ${theme.bg}, 0 0 0 3px ${ACCENTS[key].base}` : 'none',
                  transition: 'transform .15s, border-color .15s'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.transform = 'scale(1.12)')}
                onMouseLeave={(e) => (e.currentTarget.style.transform = 'scale(1)')}
              />
            ))}
          </div>
        </div>
      </div>
    </>
  )
}
