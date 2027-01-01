import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { MAX_PAGE } from '../../../shared/notepad'
import { dayKey } from '../../../shared/week'
import { keepPage, openPage, PageSaver, type SaveState } from './pageSaver'
import { dayName, type RecordingEntry } from './recording'

const timeOf = (timestamp: number): string => new Date(timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/** A page for every day, to write on next to what was dictated. Nothing here is sent anywhere. */
export function Notepad({ theme, button, recordings }: { theme: Theme; button: CSSProperties; recordings: readonly RecordingEntry[] }): ReactElement {
  const [day, setDay] = useState(() => dayKey(new Date()))
  const [written, setWritten] = useState<string[]>([])
  useEffect(() => { window.api.recordings.pageDays().then(setWritten).catch(() => {}) }, [day])
  const spoken = recordings.filter((r) => r.status === 'completed' && r.transcription?.trim())
  const days = [...new Set([dayKey(new Date()), day, ...written, ...spoken.map((r) => dayKey(new Date(r.timestamp)))])].sort().reverse()
  return (
    <section
      aria-labelledby="notepad-title"
      data-testid="notepad"
      style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', borderRadius: '14px', background: theme.bgSecondary, border: `1px solid ${theme.border}` }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 id="notepad-title" style={{ flex: 1, margin: 0, fontSize: 14, fontWeight: 600, color: theme.text }}>Notepad</h2>
        <select aria-label="Page" value={day} onChange={(e) => setDay(e.target.value)} style={{ ...button, background: undefined, backgroundColor: theme.bgSecondary /* not over the arrow */, padding: '4px 10px', fontSize: '12px' }}>
          {days.map((d) => <option key={d} value={d}>{dayName(d)}{written.includes(d) ? ' (written)' : ''}</option>)}
        </select>
      </div>
      <Page key={day} day={day} theme={theme} button={button} spoken={spoken.filter((r) => dayKey(new Date(r.timestamp)) === day).reverse()} />
    </section>
  )
}

function Page({ day, theme, button, spoken }: { day: string; theme: Theme; button: CSSProperties; spoken: RecordingEntry[] }): ReactElement {
  /** null = not read yet. */
  const [text, setText] = useState<string | null>(null)
  const [unread, setUnread] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<SaveState>('saved')
  const [confirming, setConfirming] = useState(false)
  const saver = useRef<PageSaver | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let gone = false
    const show = (s: SaveState): void => { if (!gone) setState(s) }
    const left = openPage(day)
    // It could not be saved before this page was left. One that lost to another window is given up.
    if (left && !left.clean && left.listen(show) !== 'changed') {
      saver.current = left
      setState(left.listen(show))
      setText(left.text)
    }
    const read = async (): Promise<void> => {
      if (saver.current && !saver.current.clean) return
      try {
        const stored = await window.api.recordings.page(day)
        // Something may have been typed while it was being read.
        if (gone || (saver.current && !saver.current.clean)) return
        saver.current = new PageSaver((t, base) => window.api.recordings.savePage(day, t, base), stored, show)
        keepPage(day, saver.current)
        setState('saved')
        setText(stored)
        setUnread(false)
      } catch {
        if (!gone && !saver.current) setUnread(true)
      }
    }
    const flush = (): void => saver.current?.flush()
    const focus = (): void => void read() // another window may have written here
    void read()
    window.addEventListener('focus', focus)
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      gone = true
      flush()
      window.removeEventListener('focus', focus)
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
    }
  }, [day, attempt])
  useEffect(() => {
    if (!confirming) return undefined
    const t = setTimeout(() => setConfirming(false), 3000)
    return () => clearTimeout(t)
  }, [confirming])

  const change = (next: string): void => {
    setText(next)
    saver.current?.change(next)
  }
  const small: CSSProperties = { ...button, padding: '4px 10px', fontSize: '11px' }
  const words = text?.trim() ? text.trim().split(/\s+/).length : 0

  if (unread) {
    return (
      <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13, color: theme.danger }}>
        <span style={{ flex: 1 }}>The notepad cannot be opened now. Its file is left as it is. If this does not pass, you can start a new one; the old file is kept.</span>
        <button style={small} onClick={() => void window.api.recordings.startNewNotepad().catch(() => {}).then(() => setAttempt((n) => n + 1))}>Start a new notepad</button>
      </div>
    )
  }
  return (
    <>
      <textarea
        ref={box}
        aria-label={`Your notes, ${dayName(day)}`}
        value={text ?? ''}
        readOnly={text === null}
        maxLength={MAX_PAGE}
        onChange={(e) => change(e.target.value)}
        rows={8}
        placeholder="Write or dictate here. It is saved as you type and stays on this computer."
        style={{
          width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.inputBorder}`, background: theme.inputBg,
          color: theme.text, fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6, resize: 'vertical'
        }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ flex: 1, fontSize: 12, color: theme.textMuted }}>
          {words} word{words !== 1 ? 's' : ''}{state === 'saving' ? ', saving…' : state === 'saved' && words > 0 ? ', saved' : ''}
        </span>
        {words > 0 && (
          <>
            <button style={small} onClick={() => void navigator.clipboard.writeText(text ?? '')}>Copy</button>
            <button
              style={{ ...small, minWidth: '8em', justifyContent: 'center', ...(confirming ? { color: theme.bg, background: theme.danger, borderColor: theme.danger } : {}) }}
              onClick={() => {
                setConfirming(!confirming)
                if (!confirming) return
                change('')
                box.current?.focus()
              }}
            >
              {confirming ? 'Confirm?' : 'Delete page'}
            </button>
          </>
        )}
      </div>
      {state === 'failed' && <span role="alert" style={{ fontSize: 12.5, color: theme.danger }}>Not saved yet. The app keeps trying. To be safe, copy the text before you close the window.</span>}
      {state === 'changed' && <span role="alert" style={{ fontSize: 12.5, color: theme.danger }}>This page was changed or deleted in the meantime, so your last changes are not saved. Copy them, then open the page again.</span>}
      {spoken.length > 0 && (
        <ul aria-label="Dictated that day" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {spoken.map((r) => (
            <li key={r.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '4px 10px', fontSize: 13, lineHeight: 1.5, color: theme.textSecondary }}>
              <span style={{ fontFamily: 'var(--wsp-font-mono)', fontSize: 11, lineHeight: '20px', color: theme.textMuted }}>{timeOf(r.timestamp)}</span>
              <span style={{ flex: '1 1 130px', minWidth: 0, overflowWrap: 'anywhere' }}>{r.transcription!.trim()}</span>
              <button
                style={small}
                disabled={text === null}
                aria-label={`Add to page, ${timeOf(r.timestamp)}`}
                onClick={() => change(`${text!.trimEnd()}${text!.trim() ? '\n\n' : ''}${r.transcription!.trim()}`.slice(0, MAX_PAGE))}
              >
                Add to page
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
