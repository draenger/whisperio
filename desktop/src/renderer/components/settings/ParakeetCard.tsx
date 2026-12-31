import { useState, useEffect, type ReactElement } from 'react'
import { chainWithoutParakeet } from '../../../shared/providerFormat'
import { type Theme } from '../../theme'
import { makeStyles } from './styles'
import { SectionHeader } from './controls'

type ParakeetStatus = Awaited<ReturnType<Window['api']['parakeet']['status']>>

/* EXPERIMENTAL: on-device Parakeet V3 (flag off by default). */
export function ExperimentalParakeetCard({
  enabled,
  onEnabledChange,
  s,
  theme
}: {
  enabled: boolean
  onEnabledChange: (v: boolean) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const [status, setStatus] = useState<ParakeetStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')

  useEffect(() => {
    if (!enabled) return
    window.api.parakeet.status().then(setStatus).catch(() => {})
    return window.api.models.onDownloadProgress((p) => {
      if (p.modelId.startsWith('parakeet:')) setProgress(`${p.modelId.slice(9)} ${p.percent}%`)
    })
  }, [enabled])

  const toggle = async (v: boolean): Promise<void> => {
    onEnabledChange(v)
    if (v) {
      await window.api.settings.save({ experimentalParakeet: true })
      return
    }
    // Stop any running download and the worker BEFORE the flag is saved off (cancel is not flag-gated).
    try { await window.api.parakeet.cancel() } catch { /* nothing to stop */ }
    // Turning the flag off fully undoes it: drop 'parakeet' from the saved chain too.
    const cur = await window.api.settings.load()
    const chain = chainWithoutParakeet(cur.providerChain)
    await window.api.settings.save({ experimentalParakeet: false, providerChain: chain, sttProvider: chain[0] as 'openai' })
  }

  const download = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setStatus(await window.api.parakeet.download())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  return (
    <div style={s.card}>
      <SectionHeader title="Experimental" s={s} theme={theme} />
      <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12px', color: theme.text }}>
        <input type="checkbox" checked={enabled} onChange={(e) => void toggle(e.target.checked)} />
        Enable on-device Parakeet V3 (offline speech recognition)
      </label>
      <span style={s.hint}>
        Experimental. Runs entirely on this computer after a one-time model download (about 640 MB). If it
        fails, the next provider in the chain is used.
      </span>
      {enabled && status && (
        <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <span style={s.hint}>
            Model: {status.ready ? (status.verified ? 'ready (verified)' : 'ready (not hash-verified)') : 'not downloaded'}
            {' - '}Runtime: {status.runtimeInstalled ? 'installed' : 'not installed in this build'}
          </span>
          {!status.ready && (
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button disabled={busy} onClick={() => void download()}>
                {busy ? 'Downloading...' : 'Download model'}
              </button>
              {busy && <button onClick={() => void window.api.parakeet.cancel()}>Cancel</button>}
              {progress && <span style={s.hint}>{progress}</span>}
            </div>
          )}
          {status.ready && (
            <button style={{ alignSelf: 'flex-start' }} onClick={async () => setStatus(await window.api.parakeet.delete())}>
              Delete model
            </button>
          )}
          {error && <span style={{ ...s.hint, color: theme.danger }}>{error}</span>}
        </div>
      )}
    </div>
  )
}
