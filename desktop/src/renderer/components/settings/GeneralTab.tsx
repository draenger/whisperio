import { type ReactElement } from 'react'
import { useTheme as useThemeHook } from '../../ThemeContext'
import { type Theme, type ThemeMode, tint, ACCENTS, ACCENT_ORDER, ACCENT_LABELS } from '../../theme'
import { makeStyles } from './styles'
import { Keycaps, Segmented, ToggleRow, SectionHeader } from './controls'

/** The way from a fresh install to the first dictation. Gone once a provider is usable. */
export function GetStartedCard({ hotkey, hold, onOpenProviders, s, theme }: {
  /** Null when no hotkey works. */
  hotkey: string | null
  hold: boolean
  onOpenProviders: () => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const step = { fontSize: '13px', lineHeight: 1.6, color: theme.textSecondary } as const
  return (
    <div style={{ ...s.card, borderColor: tint(theme.accent, 33) }}>
      <SectionHeader title="Get started" s={s} theme={theme} />
      <ol style={{ display: 'flex', flexDirection: 'column', gap: '6px', paddingLeft: '20px', margin: 0 }}>
        <li style={step}>Choose what turns your speech into text: a cloud provider with your own API key, or a model on your computer.</li>
        <li style={step}>Put the cursor where the text should go.</li>
        <li style={step}>
          {hotkey ? (
            <>
              {hold ? 'Hold' : 'Press'}{' '}
              <span style={{ display: 'inline-flex', gap: '4px', verticalAlign: 'middle' }}><Keycaps combo={hotkey} theme={theme} /></span>
              {hold ? ', speak, and let go.' : ', speak, and press it again.'}
            </>
          ) : 'Choose a hotkey in Hotkeys: none works at the moment.'}
        </li>
      </ol>
      <button onClick={onOpenProviders} style={{ ...s.button, alignSelf: 'flex-start' }}>Choose a provider</button>
    </div>
  )
}

/** Right after the first provider was set up: a field to try the hotkey in. */
export function TryItCard({ hotkey, hold, onDone, s, theme }: {
  /** Null when no hotkey works. */
  hotkey: string | null
  hold: boolean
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
      <textarea aria-label="Your first dictation" rows={2} style={s.textarea} />
      <button onClick={onDone} style={{ ...s.button, alignSelf: 'flex-start' }}>Done</button>
    </div>
  )
}

/* ─── Tab: General ─── */

/* Theme mode picker (Segmented, per docs/design/wz-parts.jsx). Module-level
   so the array identity is stable across renders. */

const THEME_MODE_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' }
]

export function GeneralTab({
  launchAtStartup,
  setLaunchAtStartup,
  checkForUpdates,
  setCheckForUpdates,
  restoreClipboard,
  lockTargetWindow,
  setLockTargetWindow,
  dictateAlwaysSends,
  setDictateAlwaysSends,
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
  setLaunchAtStartup: (v: boolean) => void
  checkForUpdates: boolean
  setCheckForUpdates: (v: boolean) => void
  restoreClipboard: boolean
  lockTargetWindow: boolean
  setLockTargetWindow: (v: boolean) => void
  dictateAlwaysSends: boolean
  setDictateAlwaysSends: (v: boolean) => void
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
  const { mode, setMode, accent, setAccent } = useThemeHook()

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Startup" s={s} theme={theme} />
        <ToggleRow
          label="Start with the computer"
          description="Whisperio starts in the background when you log in"
          checked={launchAtStartup}
          onChange={setLaunchAtStartup}
          theme={theme}
        />
        <ToggleRow
          label="Check for updates"
          description="Periodically contact GitHub to look for new Whisperio releases"
          checked={checkForUpdates}
          onChange={setCheckForUpdates}
          theme={theme}
        />
        <ToggleRow
          label="Allow control via whisperio:// links"
          description="Warning: any website or app can open these links. When on, whisperio://stop and whisperio://cancel work from Raycast, Alfred, Shortcuts or Stream Deck. Off by default."
          checked={allowUrlControl}
          onChange={setAllowUrlControl}
          theme={theme}
        />
        {allowUrlControl && (
          <ToggleRow
            label="Also allow links to start recording"
            description="Lets whisperio://start and whisperio://toggle begin recording (microphone) without you touching the app. Ignored while the screen is locked. whisperio://send is never allowed."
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
              description="Even if you go to another window while you speak. If that window is closed, nothing is pasted and the text stays on the clipboard. When off, the text goes to the window you are in at the end."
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
              description="Warning: in a chat this sends the message before you can read it, and in a terminal it runs the text. Works for your dictation hotkey, and only in the window where you started."
              checked={dictateAlwaysSends}
              onChange={setDictateAlwaysSends}
              theme={theme}
            />
          </>
        )}
        <ToggleRow
          label="Restore my previous clipboard after pasting"
          description="Put back the text, image, HTML or RTF you had copied before dictating, if nothing new was copied in the meantime. Files and app-specific formats are not restored. Best-effort timing; off by default."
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
              Wait before restoring. Raise it if a slow app pastes your previous clipboard instead of the dictation.
            </div>
          </div>
        )}
      </div>

      <div style={s.card}>
        <SectionHeader title="Appearance" s={s} theme={theme} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: theme.text }}>Theme</div>
            <div style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
              {THEME_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? 'Dark'}
            </div>
          </div>
          <Segmented options={THEME_MODE_OPTIONS} value={mode} onChange={setMode} theme={theme} />
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            paddingTop: 16,
            marginTop: 14,
            borderTop: `1px solid ${theme.border}`
          }}
        >
          <div style={{ flex: 1 }}>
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
