import { useState, useEffect, useCallback, useRef, type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { fullAddress, serverOrigin } from '../../../shared/serverOrigin'
import { isLeftoverModel } from '../../../shared/serverModel'
import { ApiKeyField } from './ApiKeyField'
import { makeStyles } from './styles'

/** What the check of the server at this address said. */
export interface ServerAnswer {
  address: string
  /** The key that went along. */
  key: string
  asking?: boolean
  ok?: boolean
  message?: string
  suggestion?: string
  /** It has got a second of silence and did not make text of it. */
  sentSound?: boolean
  /** It has not answered in time, which a busy server does too. */
  late?: boolean
}

export interface SelfhostedSettingsProps {
  openaiBaseUrl: string
  setOpenaiBaseUrl: (v: string) => void
  whisperModel: string
  setWhisperModel: (v: string) => void
  /** Bearer token for a private/self-hosted STT server (empty = no Authorization header, today's behavior). */
  sttApiKey: string
  /** The server that key was entered for. */
  sttApiKeyServer: string
  setSttApiKey: (v: string) => void
  /** The app's own server runs: dictation may use it from now on. */
  onServerStarted?: (address: string, model: string) => void
  /** Null when the server at the address in the field was not asked yet. */
  answer?: ServerAnswer | null
  onCheck?: (address: string) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}

/** Only on Windows does the app come with a program that runs a model (main/localServer.ts). */
export const startsModels = (): boolean => !/mac|linux/i.test(navigator.platform)

const DOWNLOAD_FAILED = 'The model was not downloaded. Check your connection and the free space on your disk, then try again.'

export function SelfhostedSettings({
  openaiBaseUrl, setOpenaiBaseUrl,
  whisperModel, setWhisperModel,
  sttApiKey, sttApiKeyServer, setSttApiKey, onServerStarted, answer = null, onCheck,
  s, theme
}: SelfhostedSettingsProps): ReactElement {
  const [mode, setMode] = useState<'managed' | 'manual'>(!startsModels() || (openaiBaseUrl && !openaiBaseUrl.includes('127.0.0.1:8178')) ? 'manual' : 'managed')
  const [models, setModels] = useState<{ id: string; name: string; size: string; description: string; filename: string }[]>([])
  const [localModels, setLocalModels] = useState<{ id: string; name: string; filename: string; size: number; downloaded: boolean }[]>([])
  const [downloading, setDownloading] = useState<Record<string, number>>({})
  const [serverStatus, setServerStatus] = useState<{ status: string; model: string | null; port: number; platform: string }>({ status: 'stopped', model: null, port: 8178, platform: 'win32' })
  const [serverStarting, setServerStarting] = useState(false)
  // Custom Model URL (ported from the formerly-unreachable ModelsTab — see
  // that component's history: it covered the same models.downloadCustom IPC
  // but was never mounted by any nav entry). Reuses this panel's existing
  // `downloading`/onDownloadProgress plumbing above, keyed by `custom:<filename>`.
  const [customUrl, setCustomUrl] = useState('')
  const [customFilename, setCustomFilename] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const cancelled = useRef(new Set<string>())

  const refresh = useCallback(async () => {
    const [avail, local, srv] = await Promise.all([
      window.api.models.available(),
      window.api.models.local(),
      window.api.server.status()
    ])
    setModels(avail)
    setLocalModels(local)
    setServerStatus(srv)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    const u1 = window.api.models.onDownloadProgress((p) => {
      setDownloading((prev) => ({ ...prev, [p.modelId]: p.percent }))
      if (p.percent >= 100) setTimeout(() => {
        setDownloading((prev) => { const n = { ...prev }; delete n[p.modelId]; return n })
        refresh()
      }, 500)
    })
    const u2 = window.api.server.onStatusChanged((s) => {
      setServerStatus(s)
      setServerStarting(false)
    })
    return () => { u1(); u2() }
  }, [refresh])

  const handleCustomDownload = useCallback(async () => {
    if (!customUrl.trim()) return
    const filename = customFilename.trim() || customUrl.split('/').pop() || 'custom-model.bin'
    const finalFilename = filename.endsWith('.bin') ? filename : filename + '.bin'
    const customId = `custom:${finalFilename}`
    setDownloading((prev) => ({ ...prev, [customId]: 0 }))
    setProblem(null)
    try {
      await window.api.models.downloadCustom(customUrl.trim(), finalFilename)
      setCustomUrl('')
      setCustomFilename('')
    } catch {
      setProblem(DOWNLOAD_FAILED)
      setDownloading((prev) => {
        const next = { ...prev }
        delete next[customId]
        return next
      })
    }
  }, [customUrl, customFilename])

  const handleDownload = async (id: string): Promise<void> => {
    setProblem(null)
    cancelled.current.delete(id)
    setDownloading((p) => ({ ...p, [id]: 0 }))
    try {
      await window.api.models.download(id)
    } catch {
      if (cancelled.current.has(id)) return
      setProblem(DOWNLOAD_FAILED)
      setDownloading((p) => { const n = { ...p }; delete n[id]; return n })
    }
  }

  const handleStart = async (filename: string): Promise<void> => {
    setProblem(null)
    setServerStarting(true)
    try {
      const { port } = await window.api.server.start(filename)
      // Through the form, which saves it. Saved past the form, its next save put the old, empty address back.
      setOpenaiBaseUrl(`http://127.0.0.1:${port}`)
      setWhisperModel(filename.replace('.bin', ''))
      onServerStarted?.(`http://127.0.0.1:${port}`, filename.replace('.bin', ''))
    } catch {
      setProblem('The local model did not start. Try again, or choose a smaller model.')
    }
    setServerStarting(false)
    refresh()
  }

  /** What the field was changed to when the person left it. */
  const [corrected, setCorrected] = useState('')
  const correct = (): string => {
    const full = fullAddress(openaiBaseUrl)
    if (full !== openaiBaseUrl) {
      setOpenaiBaseUrl(full)
      if (full !== openaiBaseUrl.trim()) setCorrected(full)
    }
    return full
  }

  const server = serverOrigin(openaiBaseUrl)
  /** Saved for another server, so it is neither shown nor sent here. It is back when the old address is. */
  const otherServersKey = !!sttApiKey && sttApiKeyServer !== server

  const downloaded = localModels.filter((m) => m.downloaded)

  return (
    <>
      {/* Where the app cannot start a model, it offers none: it would only be a big file that nothing uses. */}
      {startsModels() && (
        <div style={{ display: 'flex', gap: '4px', marginBottom: '10px' }}>
          <button aria-pressed={mode === 'managed'} onClick={() => setMode('managed')} style={{
            flex: 1, padding: '6px', fontSize: '11px', fontWeight: 600, fontFamily: 'var(--wsp-font-sans)',
            background: mode === 'managed' ? theme.accent : theme.bgTertiary,
            color: mode === 'managed' ? theme.accentInk : theme.textMuted,
            border: `1px solid ${mode === 'managed' ? theme.accent : theme.border}`,
            borderRadius: '5px 0 0 5px', cursor: 'pointer'
          }}>Whisperio Server</button>
          <button aria-pressed={mode === 'manual'} onClick={() => setMode('manual')} style={{
            flex: 1, padding: '6px', fontSize: '11px', fontWeight: 600, fontFamily: 'var(--wsp-font-sans)',
            background: mode === 'manual' ? theme.accent : theme.bgTertiary,
            color: mode === 'manual' ? theme.accentInk : theme.textMuted,
            border: `1px solid ${mode === 'manual' ? theme.accent : theme.border}`,
            borderRadius: '0 5px 5px 0', cursor: 'pointer'
          }}>Custom Server</button>
        </div>
      )}

      {mode === 'manual' ? (
        <>
          <label htmlFor="stt-server-url" style={s.label}>Server URL</label>
          <input id="stt-server-url" type="text" value={openaiBaseUrl}
            onChange={(e) => { setCorrected(''); setOpenaiBaseUrl(e.target.value) }}
            onBlur={correct}
            onKeyDown={(e) => { if (e.key === 'Enter') onCheck?.(correct()) }}
            placeholder="http://localhost:8080/v1" style={s.input} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <button type="button" disabled={!openaiBaseUrl.trim() || answer?.asking} onClick={() => onCheck?.(correct())} style={{ ...s.button, flexShrink: 0 }}>
              {answer?.asking ? 'Checking…' : 'Check server'}
            </button>
            {answer?.message && (
              <span role="status" style={{ flex: 1, minWidth: '180px', fontSize: '12.5px', lineHeight: 1.5, color: answer.ok ? theme.success : theme.danger }}>{answer.message}</span>
            )}
          </div>
          {/* Below the button: above it, leaving the field moved the button away from under the mouse, and the click was lost. */}
          {corrected && corrected === openaiBaseUrl && <span role="status" style={s.hint}>Changed to {corrected}</span>}
          {answer?.suggestion && (
            <button type="button" onClick={() => { setOpenaiBaseUrl(answer.suggestion!); onCheck?.(answer.suggestion!) }} style={{ ...s.button, alignSelf: 'flex-start' }}>
              Use {answer.suggestion}
            </button>
          )}
          <span style={s.hint}>The check sends nothing you said. The server gets an empty request, for some servers also one second of silence, and the key you entered for it.</span>
          <span style={s.hint}>
            {!startsModels() && 'Whisperio cannot start a model on this system. Start a server yourself, for example whisper-server of whisper.cpp, and enter its address. For whisper-server that is http://localhost:8080, without /v1. '}
            Any OpenAI-compatible STT server. http:// only for local/private hosts — public endpoints require https://.
          </span>
          <label htmlFor="stt-server-model" style={{ ...s.label, marginTop: '8px' }}>Model Name</label>
          <input id="stt-server-model" type="text" value={whisperModel} onChange={(e) => setWhisperModel(e.target.value)} placeholder="whisper-1" style={s.input} />
          {isLeftoverModel(openaiBaseUrl, whisperModel) && (
            <span style={s.hint}>{whisperModel} belongs to the Whisperio Server, so your server does not get this name. If it needs one, enter the name it uses.</span>
          )}
          <ApiKeyField
            label="API Key (optional)"
            provider="Server"
            value={otherServersKey ? '' : sttApiKey}
            disabled={!server}
            onChange={setSttApiKey}
            placeholder="Bearer token, if your server requires one"
            hint={!server
              ? 'Enter the address of the server first.'
              : otherServersKey
                ? `The saved key is for ${sttApiKeyServer || 'another server'} and is not sent here. If this server needs a key, enter it.`
                : "Leave blank if your server doesn't require a token."}
            first={false}
            s={s}
          />
        </>
      ) : (
        <>
          {/* Server status */}
          {serverStatus.platform === 'win32' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px', padding: '8px 10px', borderRadius: '6px', background: theme.bgTertiary }}>
              <div style={{
                width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0,
                background: serverStatus.status === 'running' ? theme.success : serverStatus.status === 'starting' ? theme.accent : theme.textMuted,
                boxShadow: serverStatus.status === 'running' ? `0 0 6px ${theme.successGlow}` : 'none'
              }} />
              <div style={{ flex: 1, fontSize: '12px' }}>
                <span style={{ color: theme.text, fontWeight: 500 }}>
                  {serverStatus.status === 'running' ? `Running — port ${serverStatus.port}` :
                   serverStatus.status === 'starting' ? 'Starting...' : 'Stopped'}
                </span>
                {serverStatus.model && <span style={{ color: theme.textMuted, marginLeft: '6px' }}>{serverStatus.model}</span>}
              </div>
              {serverStatus.status === 'running' ? (
                <button onClick={async () => { await window.api.server.stop(); refresh() }}
                  style={{ background: 'transparent', border: `1px solid ${theme.border}`, borderRadius: '4px', padding: '3px 8px', fontSize: '10px', color: theme.danger, cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)' }}>Stop</button>
              ) : (
                <select aria-label="Start the local server with a model" disabled={serverStarting || downloaded.length === 0}
                  onChange={(e) => { if (e.target.value) void handleStart(e.target.value); e.target.value = '' }}
                  style={{ ...s.select, width: 'auto', padding: '3px 8px', fontSize: '10px' }}>
                  <option value="">{serverStarting ? 'Starting...' : 'Start...'}</option>
                  {downloaded.map((m) => <option key={m.filename} value={m.filename}>{m.name}</option>)}
                </select>
              )}
            </div>
          )}
          {problem && <div role="alert" style={{ fontSize: '12px', color: theme.danger, marginBottom: '8px' }}>{problem}</div>}

          {/* Model list */}
          <div style={s.label}>Models</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' }}>
            {models.map((model) => {
              const isDown = localModels.some((m) => m.id === model.id && m.downloaded)
              const progress = downloading[model.id]
              const isActive = progress !== undefined
              return (
                <div key={model.id} style={{
                  display: 'flex', alignItems: 'center', gap: '8px',
                  padding: '6px 8px', borderRadius: '6px',
                  background: theme.bgTertiary,
                  border: `1px solid ${isDown ? tint(theme.accent, 19) : 'transparent'}`
                }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontSize: '12px', fontWeight: 500, color: theme.text }}>{model.name}</span>
                    <span style={{ fontSize: '10px', color: theme.textMuted, marginLeft: '6px' }}>{model.size}</span>
                    {isActive && (
                      <div style={{ marginTop: '3px', height: '3px', borderRadius: '2px', background: theme.border, overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${progress}%`, background: theme.accent, transition: 'width 0.3s' }} />
                      </div>
                    )}
                  </div>
                  {isDown ? (
                    <button aria-label={`Remove ${model.name}`} onClick={async () => { await window.api.models.delete(model.id); refresh() }}
                      style={{ background: 'transparent', border: 'none', fontSize: '10px', color: theme.textMuted, cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)', padding: '2px 6px' }}>Remove</button>
                  ) : isActive ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontSize: '10px', color: theme.accent }}>{progress}%</span>
                      <button
                        onClick={async () => {
                          cancelled.current.add(model.id)
                          const ok = await window.api.models.cancelDownload(model.id)
                          if (!ok) {
                            console.warn(`[SettingsForm] cancelDownload(${model.id}) reported no active download`)
                          }
                          setDownloading((p) => { const n = { ...p }; delete n[model.id]; return n })
                        }}
                        style={{ background: 'transparent', border: `1px solid ${theme.border}`, borderRadius: '4px', padding: '2px 6px', fontSize: '10px', color: theme.textMuted, cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)' }}
                      >Cancel</button>
                    </div>
                  ) : (
                    <button aria-label={`Get ${model.name}`} onClick={() => void handleDownload(model.id)}
                      style={{ background: theme.accent, border: 'none', borderRadius: '4px', padding: '3px 8px', fontSize: '10px', color: theme.accentInk, cursor: 'pointer', fontWeight: 500, fontFamily: 'var(--wsp-font-sans)' }}>Get</button>
                  )}
                </div>
              )
            })}
          </div>

          {/* Custom Model URL — reuses the same models.downloadCustom IPC as the catalog above */}
          <label htmlFor="custom-model-url" style={{ ...s.label, marginTop: '10px' }}>Custom model URL</label>
          <span style={s.hint}>
            Paste a direct URL to any GGML .bin model file (HuggingFace or other source).
          </span>
          <input id="custom-model-url"
            type="text"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="https://huggingface.co/user/repo/resolve/main/model.bin"
            style={{ ...s.input, marginTop: '4px' }}
          />
          <input
            type="text"
            value={customFilename}
            aria-label="Model file name"
            onChange={(e) => setCustomFilename(e.target.value)}
            placeholder="Filename (optional, auto-detected from URL)"
            style={{ ...s.input, marginTop: '4px' }}
          />
          <button
            onClick={handleCustomDownload}
            disabled={!customUrl.trim()}
            style={{
              ...s.button as React.CSSProperties,
              marginTop: '8px',
              opacity: customUrl.trim() ? 1 : 0.5,
              alignSelf: 'flex-start',
              padding: '6px 14px',
              fontSize: '11px'
            }}
          >
            Download from URL
          </button>
        </>
      )}
    </>
  )
}
