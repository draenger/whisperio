import { useState, useEffect, type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { makeStyles } from './styles'
import { SectionHeader } from './controls'

// Derived from the global window.api typings (preload) without a cross-project import
type UpdaterState = Awaited<ReturnType<Window['api']['updater']['getStatus']>>

/** Subscribes to auto-update status from the main process. */
export function useUpdater(): UpdaterState | null {
  const [state, setState] = useState<UpdaterState | null>(null)
  useEffect(() => {
    window.api.updater.getStatus().then(setState)
    const off = window.api.updater.onStatus(setState)
    return off
  }, [])
  return state
}

/** Full-width banner shown when an update is downloading / ready / failed. */
export function UpdateBanner({ state, theme }: { state: UpdaterState | null; theme: Theme }): ReactElement | null {
  const [installing, setInstalling] = useState(false)

  if (!state) return null
  const { status, version, percent, manualDownloadUrl } = state
  // Never banner an update problem at the user — only progress/ready states.
  if (status === 'idle' || status === 'checking' || status === 'not-available' || status === 'error') return null
  const manual = status === 'available' && !!manualDownloadUrl

  const ready = status === 'downloaded'
  const accent = theme.accent

  // After the guard above, status is one of: downloaded | downloading | available.
  let message = ''
  if (ready) message = `Whisperio ${version} is ready to install.`
  else if (status === 'downloading') message = `Downloading update ${version ? 'v' + version : ''}… ${percent ?? 0}%`
  else if (manual) message = `Update ${version ? 'v' + version : ''} available — download it from the Releases page.`
  else if (status === 'available') message = `Update ${version ? 'v' + version : ''} found — downloading…`

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '11px 16px',
      background: tint(accent, 7),
      borderBottom: `1px solid ${tint(accent, 20)}`,
      flexShrink: 0
    }}>
      <div style={{
        width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0, background: accent,
        boxShadow: ready ? `0 0 8px ${accent}` : 'none'
      }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '13px', fontWeight: 600, color: theme.text }}>
          {ready ? 'Update ready — restart to install' : manual ? 'Update available' : 'Updating Whisperio'}
        </div>
        <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '1px' }}>{message}</div>
        {status === 'downloading' && (
          <div style={{ marginTop: '6px', height: '4px', borderRadius: '2px', background: theme.bgTertiary, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${percent ?? 0}%`, background: accent, borderRadius: '2px', transition: 'width 0.3s' }} />
          </div>
        )}
      </div>
      {ready && (
        <button
          onClick={async () => { setInstalling(true); await window.api.updater.install() }}
          disabled={installing}
          style={{
            background: accent, border: 'none', borderRadius: '10px', padding: '8px 16px',
            fontSize: '12px', fontWeight: 600, color: theme.accentInk, cursor: installing ? 'default' : 'pointer',
            fontFamily: 'var(--wsp-font-sans)', flexShrink: 0, opacity: installing ? 0.6 : 1
          }}
        >{installing ? 'Restarting…' : 'Restart now'}</button>
      )}
      {manual && (
        <button
          onClick={() => window.api.updater.openReleases()}
          style={{
            background: accent, border: 'none', borderRadius: '10px', padding: '8px 16px',
            fontSize: '12px', fontWeight: 600, color: theme.accentInk, cursor: 'pointer',
            fontFamily: 'var(--wsp-font-sans)', flexShrink: 0
          }}
        >Open Releases</button>
      )}
    </div>
  )
}

/** Dedicated Updates settings tab. */
export function UpdatesTab({ state, s, theme, automatic }: {
  /** Checks on its own; otherwise only on request. */
  automatic: boolean
  state: UpdaterState | null
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [installing, setInstalling] = useState(false)
  const status = state?.status ?? 'idle'
  const checking = status === 'checking'
  const downloading = status === 'downloading'
  const ready = status === 'downloaded'
  const failed = status === 'error'

  const dotColor = ready ? theme.accent
    : downloading || checking ? theme.accent
    : failed || status === 'idle' || state?.noFileForThisSystem ? theme.textMuted
    : theme.success

  let headline: string
  let detail: string
  if (ready) {
    headline = 'Update ready to install'
    detail = `Whisperio ${state?.version} has been downloaded. Restart to finish installing.`
  } else if (downloading) {
    headline = 'Downloading update…'
    detail = `Whisperio ${state?.version ?? ''} — ${state?.percent ?? 0}%`
  } else if (checking) {
    headline = 'Checking for updates…'
    detail = 'Contacting the update server.'
  } else if (status === 'available' && state?.manualDownloadUrl) {
    headline = 'Update available'
    detail = `Whisperio ${state.version ?? ''} is available. Automatic install is not supported here — download it from the Releases page.`
  } else if (status === 'available') {
    headline = 'Update found'
    detail = `Whisperio ${state?.version ?? ''} is downloading in the background.`
  } else if (failed && state?.manualDownloadUrl) {
    headline = "Update couldn't be verified"
    detail = state.error ?? 'Download the latest version from the Releases page.'
  } else if (failed && state?.version) {
    headline = 'The update did not work'
    detail = `Whisperio ${state.version} could not be downloaded or prepared. Choose Check now to try again.`
  } else if (failed) {
    // Never show the raw updater error — keep it calm and non-blocking.
    headline = "Couldn't check right now"
    detail = automatic ? "No problem — keep using Whisperio. It'll check again automatically later." : 'Choose Check now to try again.'
  } else if (status === 'idle') {
    headline = 'Not checked yet'
    detail = 'Choose Check now to look for a newer version.'
  } else if (state?.noFileForThisSystem) {
    const system = /Mac/i.test(navigator.platform) ? 'Mac' : 'this system'
    headline = `No newer version for ${system} yet`
    detail = `The newest Whisperio release has no file for ${system}. You can keep using this version.`
  } else {
    headline = "You're up to date"
    detail = 'Whisperio is running the latest available version.'
  }

  return (
    <>
      <div style={s.card}>
        <SectionHeader title="Software Updates" s={s} theme={theme} />

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '4px' }}>
          <div style={{
            width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0, background: dotColor,
            boxShadow: ready ? `0 0 8px ${dotColor}` : 'none'
          }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: '14px', fontWeight: 600, color: theme.text }}>{headline}</div>
            <div style={{ fontSize: '12.5px', color: theme.textMuted, marginTop: '2px' }}>{detail}</div>
          </div>
          {state?.manualDownloadUrl && (status === 'available' || failed) ? (
            <button
              onClick={() => window.api.updater.openReleases()}
              style={{
                background: theme.accent, border: 'none', borderRadius: '8px', padding: '8px 18px',
                fontSize: '13px', fontWeight: 600, color: theme.accentInk, cursor: 'pointer',
                fontFamily: 'var(--wsp-font-sans)', flexShrink: 0
              }}
            >Open Releases</button>
          ) : ready ? (
            <button
              onClick={async () => { setInstalling(true); await window.api.updater.install() }}
              disabled={installing}
              style={{
                background: theme.accent, border: 'none', borderRadius: '8px', padding: '8px 18px',
                fontSize: '13px', fontWeight: 600, color: theme.accentInk, cursor: installing ? 'default' : 'pointer',
                fontFamily: 'var(--wsp-font-sans)', flexShrink: 0, opacity: installing ? 0.6 : 1
              }}
            >{installing ? 'Restarting…' : 'Restart now'}</button>
          ) : (
            <button
              onClick={() => window.api.updater.check()}
              disabled={checking || downloading}
              style={{
                background: 'transparent', border: `1px solid ${theme.border}`, borderRadius: '8px',
                padding: '8px 18px', fontSize: '13px', fontWeight: 500,
                color: checking || downloading ? theme.textMuted : theme.accent,
                cursor: checking || downloading ? 'default' : 'pointer',
                fontFamily: 'var(--wsp-font-sans)', flexShrink: 0,
                opacity: checking || downloading ? 0.6 : 1
              }}
            >Check now</button>
          )}
        </div>

        {downloading && (
          <div style={{ marginTop: '12px', height: '5px', borderRadius: '3px', background: theme.bgTertiary, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${state?.percent ?? 0}%`, background: theme.accent, borderRadius: '3px', transition: 'width 0.3s' }} />
          </div>
        )}

        <div style={{ marginTop: '14px', paddingTop: '14px', borderTop: `1px solid ${theme.border}`, display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
          <span style={{ color: theme.textMuted }}>Installed version</span>
          <span style={{ color: theme.text, fontWeight: 500 }}>v{state?.currentVersion ?? '—'}</span>
        </div>
      </div>

      <div style={s.card}>
        <SectionHeader title="How updates work" s={s} theme={theme} />
        <span style={s.hint}>
          {automatic
            ? 'Whisperio looks for updates after the start and every 4 hours.'
            : 'Whisperio looks for updates only when you ask it to, because “Check for updates” is off in General.'}{' '}
          {/linux/i.test(navigator.platform)
            ? 'A new version is shown here with a link to the Releases page. You download and install it yourself.'
            : `A new version downloads in the background while you keep working. When it is ready, you get a
          notification and a “Restart now” button here and in the tray menu. It is installed when you click it${/mac/i.test(navigator.platform) ? ' or when you quit Whisperio' : ''}.`}
        </span>
      </div>
    </>
  )
}
