import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { makeStyles } from './styles'
import { SectionHeader } from './controls'

type GithubStatus = Awaited<ReturnType<Window['api']['github']['status']>>

type GithubRepo = Awaited<ReturnType<Window['api']['github']['listRepos']>>[number]

/**
 * GitHub secret-store tab. The renderer never sees the access token or the
 * encryption key — it only drives the main-process flow (connect → pick repo →
 * push/pull) and shows status. Secrets are sealed client-side in main before
 * they ever reach GitHub.
 */
export function SyncTab({ s, theme }: { s: ReturnType<typeof makeStyles>; theme: Theme }): ReactElement {
  const [status, setStatus] = useState<GithubStatus | null>(null)
  const [prompt, setPrompt] = useState<{ userCode: string; verificationUri: string } | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [repos, setRepos] = useState<GithubRepo[] | null>(null)
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState<'push' | 'pull' | null>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = useCallback(async () => {
    const st = await window.api.github.status()
    setStatus(st)
    return st
  }, [])

  useEffect(() => {
    refresh()
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [refresh])

  const flash = useCallback((kind: 'ok' | 'err', text: string) => {
    setMessage({ kind, text })
    setTimeout(() => setMessage(null), 4000)
  }, [])

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true)
    try {
      setRepos(await window.api.github.listRepos())
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Failed to load repositories')
    } finally {
      setLoadingRepos(false)
    }
  }, [flash])

  const poll = useCallback(async () => {
    try {
      const r = await window.api.github.poll()
      if (r.status === 'pending') {
        pollTimer.current = setTimeout(poll, 5000)
        return
      }
      setConnecting(false)
      setPrompt(null)
      if (r.status === 'authorized') {
        await refresh()
        loadRepos()
        flash('ok', `Connected as ${r.user || 'GitHub user'}`)
      } else if (r.status === 'expired') {
        flash('err', 'Authorization expired — please try again')
      } else if (r.status === 'denied') {
        flash('err', 'Authorization was denied')
      } else {
        flash('err', r.message || 'Connection failed')
      }
    } catch (e) {
      setConnecting(false)
      setPrompt(null)
      flash('err', e instanceof Error ? e.message : 'Connection failed')
    }
  }, [refresh, loadRepos, flash])

  const handleConnect = useCallback(async () => {
    setConnecting(true)
    setMessage(null)
    try {
      const p = await window.api.github.connect()
      setPrompt({ userCode: p.userCode, verificationUri: p.verificationUri })
      pollTimer.current = setTimeout(poll, 5000)
    } catch (e) {
      setConnecting(false)
      flash('err', e instanceof Error ? e.message : 'Could not start GitHub connection')
    }
  }, [poll, flash])

  const handleSelectRepo = useCallback(async (repo: GithubRepo) => {
    await window.api.github.selectRepo(repo.fullName, repo.defaultBranch)
    setPicking(false)
    await refresh()
    flash('ok', `Store set to ${repo.fullName}`)
  }, [refresh, flash])

  const handleDisconnect = useCallback(async () => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
    setPrompt(null)
    setRepos(null)
    setStatus(await window.api.github.disconnect())
  }, [])

  const handlePush = useCallback(async () => {
    setBusy('push')
    try {
      const r = await window.api.github.push()
      flash('ok', `Encrypted secrets pushed to ${r.path}`)
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Push failed')
    } finally {
      setBusy(null)
    }
  }, [flash])

  const handlePull = useCallback(async () => {
    setBusy('pull')
    try {
      const r = await window.api.github.pull()
      if (r.notStored) flash('err', `${r.notStored} of ${r.keys.length} keys could not be stored on this computer. They work until you quit Whisperio.`)
      else flash('ok', `Pulled & decrypted ${r.keys.length} secret${r.keys.length === 1 ? '' : 's'}`)
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Pull failed')
    } finally {
      setBusy(null)
    }
  }, [flash])

  const btnPrimary: React.CSSProperties = {
    background: theme.accent, color: theme.accentInk, border: 'none', borderRadius: '8px',
    padding: '9px 18px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
    fontFamily: 'var(--wsp-font-sans)'
  }
  const btnGhost: React.CSSProperties = {
    background: 'transparent', color: theme.accent, border: `1px solid ${theme.border}`,
    borderRadius: '8px', padding: '9px 18px', fontSize: '13px', fontWeight: 500,
    cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)'
  }

  if (!status) {
    return <div style={s.card}><span style={s.hint}>Loading…</span></div>
  }

  const showPicker = status.connected && (picking || !status.repo)

  return (
    <>
      {/* Security explainer — always visible */}
      <div style={{ ...s.card, background: tint(theme.accent, 5), border: `1px solid ${tint(theme.accent, 20)}`, borderRadius: '10px', padding: '14px 16px' }}>
        <SectionHeader title="Encrypted secret store" s={s} theme={theme} />
        <span style={s.hint}>
          Connect a GitHub repo to back up your API keys. Everything is encrypted on THIS device
          with AES-256-GCM before it leaves the app — the key stays in this system&apos;s secure storage and is
          never uploaded. Only unreadable ciphertext is committed to the repo, so GitHub and any
          collaborators can never see your keys.
        </span>
      </div>

      {message && (
        <div style={{
          ...s.card, padding: '10px 14px', borderRadius: '8px',
          background: message.kind === 'ok' ? tint(theme.success, 9) : tint(theme.danger, 9),
          border: `1px solid ${message.kind === 'ok' ? tint(theme.success, 33) : tint(theme.danger, 33)}`
        }}>
          <span style={{ fontSize: '12.5px', color: message.kind === 'ok' ? theme.success : theme.danger, fontWeight: 500 }}>
            {message.text}
          </span>
        </div>
      )}

      {!status.vaultAvailable && (
        <div style={s.card}>
          <span style={{ fontSize: '13px', color: theme.danger, fontWeight: 600 }}>Secure storage unavailable</span>
          <span style={s.hint}>
            Secure storage isn’t available on this system, so Whisperio will not sync secrets
            (it refuses to store them unencrypted). Sync is disabled.
          </span>
        </div>
      )}

      {status.vaultAvailable && !status.clientConfigured && (
        <div style={s.card}>
          <SectionHeader title="Setup required" s={s} theme={theme} />
          <span style={s.hint}>
            A GitHub OAuth App (with Device Flow enabled and the <code>repo</code> scope) must be
            configured for this build. Set <code>WHISPERIO_GITHUB_CLIENT_ID</code> to its client id,
            then restart Whisperio. The connection flow below activates once it’s set.
          </span>
        </div>
      )}

      {/* Connection card */}
      {status.vaultAvailable && status.clientConfigured && (
        <div style={s.card}>
          <SectionHeader title="GitHub connection" s={s} theme={theme} />

          {!status.connected && !prompt && (
            <>
              <span style={s.hint}>Authorize Whisperio in your browser to use a repo as your secret store.</span>
              <div>
                <button onClick={handleConnect} disabled={connecting} style={{ ...btnPrimary, opacity: connecting ? 0.6 : 1 }}>
                  {connecting ? 'Starting…' : 'Connect GitHub'}
                </button>
              </div>
            </>
          )}

          {prompt && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <span style={s.hint}>
                Your browser opened <b>{prompt.verificationUri}</b>. Enter this code to authorize, then
                come back — Whisperio is waiting.
              </span>
              <div style={{
                fontFamily: 'var(--wsp-font-mono)', fontSize: '26px', fontWeight: 700,
                letterSpacing: '0.22em', color: theme.accent, padding: '10px 0'
              }}>{prompt.userCode}</div>
              <span style={{ fontSize: '11px', color: theme.textMuted }}>Waiting for authorization…</span>
            </div>
          )}

          {status.connected && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: theme.success, boxShadow: `0 0 6px ${theme.success}` }} />
              <span style={{ fontSize: '13px', color: theme.text, fontWeight: 600 }}>
                Connected{status.user ? ` as ${status.user}` : ''}
              </span>
              <div style={{ flex: 1 }} />
              <button onClick={handleDisconnect} style={{ ...btnGhost, color: theme.danger, padding: '6px 12px', fontSize: '12px' }}>Disconnect</button>
            </div>
          )}
        </div>
      )}

      {/* Repo picker */}
      {showPicker && (
        <div style={s.card}>
          <SectionHeader title="Choose store repository" s={s} theme={theme} />
          {!repos && !loadingRepos && (
            <button onClick={loadRepos} style={btnGhost}>Load my repositories</button>
          )}
          {loadingRepos && <span style={s.hint}>Loading repositories…</span>}
          {repos && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '260px', overflowY: 'auto' }}>
              {repos.length === 0 && <span style={s.hint}>No repositories found.</span>}
              {repos.map((r) => (
                <button key={r.fullName} onClick={() => handleSelectRepo(r)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px', textAlign: 'left',
                    padding: '9px 11px', borderRadius: '8px', cursor: 'pointer',
                    background: r.fullName === status.repo ? tint(theme.accent, 9) : theme.inputBg,
                    border: `1px solid ${r.fullName === status.repo ? tint(theme.accent, 33) : theme.inputBorder}`,
                    fontFamily: 'var(--wsp-font-sans)'
                  }}>
                  <span style={{ fontSize: '13px', fontWeight: 500, color: theme.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.fullName}</span>
                  <span style={{
                    fontSize: '10px', fontWeight: 600, padding: '2px 7px', borderRadius: '999px',
                    background: r.private ? tint(theme.accent, 13) : theme.bgTertiary, color: r.private ? theme.accent : theme.textMuted
                  }}>{r.private ? 'private' : 'public'}</span>
                </button>
              ))}
            </div>
          )}
          {status.repo && (
            <button onClick={() => setPicking(false)} style={{ ...btnGhost, alignSelf: 'flex-start', padding: '6px 12px', fontSize: '12px' }}>Cancel</button>
          )}
        </div>
      )}

      {/* Sync actions */}
      {status.connected && status.repo && !picking && (
        <div style={s.card}>
          <SectionHeader title="Secret store" s={s} theme={theme} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={s.hint}>Store repo:</span>
            <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: '12px', color: theme.text }}>{status.repo}</span>
            <span style={{ fontSize: '11px', color: theme.textMuted }}>({status.branch || 'default'})</span>
            <button onClick={() => { setPicking(true); if (!repos) loadRepos() }} style={{ ...btnGhost, padding: '4px 10px', fontSize: '11px' }}>Change</button>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button onClick={handlePush} disabled={busy !== null} style={{ ...btnPrimary, opacity: busy ? 0.6 : 1 }}>
              {busy === 'push' ? 'Encrypting & pushing…' : 'Encrypt & push'}
            </button>
            <button onClick={handlePull} disabled={busy !== null} style={{ ...btnGhost, opacity: busy ? 0.6 : 1 }}>
              {busy === 'pull' ? 'Pulling & decrypting…' : 'Pull & decrypt'}
            </button>
          </div>
          <span style={{ ...s.hint, marginTop: '6px' }}>
            Push encrypts your current API keys and commits the result. Pull restores them on this
            computer. Another computer cannot read them, because the encryption key never leaves this one.
          </span>
        </div>
      )}
    </>
  )
}
