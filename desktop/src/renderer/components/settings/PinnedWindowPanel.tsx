import { useCallback, useEffect, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import type { Theme } from '../../theme'

type PinnedStatus = NonNullable<Awaited<ReturnType<Window['api']['windows']['pinned']>>>
type PinnedWindow = Awaited<ReturnType<Window['api']['windows']['list']>>[number]

/** Settings > General > Pasting: shows the pinned window and lets the user pick one. */
export function PinnedWindowPanel({ theme }: { theme: Theme }): ReactElement | null {
  const [supported, setSupported] = useState(false)
  const [pinned, setPinned] = useState<PinnedStatus | null>(null)
  const [choices, setChoices] = useState<PinnedWindow[] | null>(null)
  const api = window.api.windows

  const refresh = useCallback(async () => {
    try {
      setPinned((await api?.pinned()) ?? null)
    } catch (err) {
      console.error('[PinnedWindowPanel] could not read the pinned window:', err)
    }
  }, [api])

  useEffect(() => {
    if (!api) return undefined
    api.supported().then(setSupported, () => setSupported(false))
    void refresh()
    // The pin can change from the hotkey or the tray; availability changes when
    // windows open/close, so re-check whenever this window regains focus.
    const unsubscribe = api.onPinnedChanged(() => void refresh())
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [api, refresh])

  if (!supported || !api) return null

  const button: CSSProperties = {
    background: theme.inputBg,
    border: `1px solid ${theme.border}`,
    borderRadius: '8px',
    padding: '6px 13px',
    fontSize: '12px',
    fontWeight: 600,
    color: theme.textSecondary,
    cursor: 'pointer',
    flexShrink: 0
  }
  const ellipsis: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

  const openPicker = async (): Promise<void> => {
    setChoices(await api.list().catch(() => []))
  }
  const choose = async (id: number): Promise<void> => {
    await api.pin(id)
    setChoices(null)
    await refresh()
  }

  return (
    <div style={{ padding: '10px 0' }} data-testid="pinned-window-panel">
      <div style={{ fontSize: '14px', fontWeight: 500, color: theme.text }}>Pinned window</div>
      <div style={{ fontSize: '12px', color: theme.textMuted, marginTop: '2px' }}>
        Assign one window and every dictation goes there, without clicking into it first. If it cannot be
        reached, nothing is pasted and the text stays on the clipboard. Command mode is not affected.
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px' }}>
        <div style={{ flex: 1, minWidth: 0 }} data-testid="pinned-window-current">
          {pinned ? (
            <>
              <div style={{ ...ellipsis, fontSize: '13px', color: theme.text }} title={pinned.title}>
                📌 {pinned.title}
              </div>
              <div style={{ fontSize: '11px', color: theme.textMuted }}>
                {pinned.processName}
                {pinned.available ? ' · ready' : ' · not found — open it or pin another window'}
              </div>
            </>
          ) : (
            <div style={{ fontSize: '13px', color: theme.textMuted }}>No window pinned</div>
          )}
        </div>
        <button style={button} onClick={() => (choices ? setChoices(null) : void openPicker())}>
          {choices ? 'Close list' : 'Choose window'}
        </button>
        {pinned && (
          <button style={button} onClick={() => void api.unpin().then(refresh)}>
            Unpin
          </button>
        )}
      </div>
      {choices && (
        <div
          style={{
            marginTop: '8px',
            maxHeight: '220px',
            overflowY: 'auto',
            border: `1px solid ${theme.border}`,
            borderRadius: '8px'
          }}
        >
          {choices.length === 0 && (
            <div style={{ padding: '10px', fontSize: '12px', color: theme.textMuted }}>
              No open windows found
            </div>
          )}
          {choices.map((w) => (
            <div key={w.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 10px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ ...ellipsis, fontSize: '13px', color: theme.text }} title={w.title}>
                  {w.title}
                </div>
                <div style={{ fontSize: '11px', color: theme.textMuted }}>{w.processName}</div>
              </div>
              <button style={button} aria-label={`Pin ${w.title}`} onClick={() => void choose(w.id)}>
                Pin
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
