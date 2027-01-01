import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'

/**
 * The text of a recording, or of one turn of a conversation, which the user can correct. What was transcribed
 * is kept: "Undo" takes back the last change,
 * "Show the original" and "Back to the original" lead to the transcribed text as long as it is a different one.
 * Leaving with an unsaved change saves it, because Undo and the original are still there, and typed text is not.
 */
export function NoteText({ theme, button, text, originalText, turnOf, canEdit = true, onTyping, onSave }: {
  theme: Theme
  button: CSSProperties
  text: string
  /** What was transcribed, when it is another text. */
  originalText: string | undefined
  /** Who said it, for a turn of a conversation. */
  turnOf?: string
  /** Off: the text is only shown, but one that was changed still says so. */
  canEdit?: boolean
  /** 1 when there is something typed that is not saved yet, -1 when that is over. */
  onTyping?: (by: 1 | -1) => void
  /** False when it was not saved. */
  onSave: (text: string, base: string) => Promise<boolean>
}): ReactElement {
  /** Null = not being edited. */
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null)
  const [before, setBefore] = useState<{ text: string; after: string } | null>(null)
  const [original, setOriginal] = useState(false)
  const [failed, setFailed] = useState(false)
  const edit = useRef<HTMLButtonElement>(null)
  const unsaved = useRef<(() => void) | null>(null)
  const changed = !!draft && draft.text !== draft.base && !!draft.text.trim()
  unsaved.current = changed ? () => void onSave(draft.text, draft.base) : null
  useEffect(() => {
    const keep = (): void => {
      unsaved.current?.()
      unsaved.current = null
    }
    window.addEventListener('pagehide', keep)
    return () => {
      window.removeEventListener('pagehide', keep)
      keep()
    }
  }, [])

  useEffect(() => {
    if (!changed) return undefined
    onTyping?.(1)
    return () => onTyping?.(-1)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the change itself counts
  }, [changed])

  const close = (): void => {
    setDraft(null)
    setFailed(false)
    requestAnimationFrame(() => edit.current?.focus())
  }
  const change = async (next: string, base: string): Promise<boolean> => {
    setFailed(false)
    const ok = await onSave(next, base).catch(() => false)
    setFailed(!ok)
    return ok
  }
  const save = async (): Promise<void> => {
    if (!draft) return
    if (!changed) return close()
    if (!(await change(draft.text, draft.base))) return
    setBefore({ text: draft.base, after: draft.text })
    close()
  }
  const goBack = async (to: string): Promise<void> => {
    if (!(await change(to, text))) return
    setBefore(null)
    setOriginal(false)
    edit.current?.focus()
  }

  const small: CSSProperties = { ...button, padding: '5px 11px', fontSize: 12 }
  const row: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }
  const warning = failed && (
    <span role="alert" style={{ fontSize: 12.5, lineHeight: 1.5, color: theme.danger }}>
      Not saved. The text may have changed in another window, or the history cannot be written now. Copy your version before you close this.
    </span>
  )

  if (draft) {
    return (
      <div>
        <textarea
          autoFocus
          aria-label={`Text of ${turnOf ?? 'the recording'}`}
          value={draft.text}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void save()
            }
          }}
          rows={Math.min(24, Math.max(turnOf ? 2 : 5, Math.ceil(draft.text.length / 70) + draft.text.split('\n').length))}
          style={{
            width: '100%', boxSizing: 'border-box', resize: 'vertical', padding: '10px 12px', borderRadius: 10, fontSize: 14.5, lineHeight: 1.75,
            border: `1px solid ${theme.inputBorder}`, background: theme.inputBg, color: theme.text, fontFamily: 'inherit'
          }}
        />
        <div style={row}>
          <button style={small} disabled={!draft.text.trim()} onClick={() => void save()}>Save</button>
          <button style={small} onClick={close}>Cancel</button>
          {warning}
        </div>
      </div>
    )
  }
  return (
    <div>
      <div style={{ fontSize: 14.5, color: theme.text, lineHeight: turnOf ? 1.6 : 1.75, whiteSpace: 'pre-wrap' }}>{text}</div>
      {original && originalText !== undefined && (
        <div data-testid="original-text" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13.5, color: theme.textSecondary, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
          {originalText}
        </div>
      )}
      {(canEdit || originalText !== undefined || failed) && <div style={turnOf ? { ...row, marginTop: 6 } : row}>
        {canEdit && <button ref={edit} style={small} aria-label={turnOf && `Edit text of ${turnOf}`} onClick={() => { setFailed(false); setDraft({ text, base: text }) }}>Edit text</button>}
        {canEdit && before && before.after === text && <button style={small} onClick={() => void goBack(before.text)}>Undo</button>}
        {originalText !== undefined && (
          <>
            <button style={small} aria-expanded={original} onClick={() => setOriginal(!original)}>{original ? 'Hide the original' : 'Show the original'}</button>
            {canEdit && original && <button style={small} onClick={() => void goBack(originalText)}>Back to the original</button>}
            <span style={{ fontSize: 12, color: theme.textMuted }}>You changed this text.</span>
          </>
        )}
        {warning}
      </div>}
    </div>
  )
}
