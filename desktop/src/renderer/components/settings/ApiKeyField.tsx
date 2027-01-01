import { useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { isSavedKey, savedEnding } from '../../../shared/savedKey'
import { KeyStorageHint } from './KeyStorageHint'

/**
 * One provider key: a label tied to its field, plus where the key is stored. A stored key does not come to this window,
 * only how it ends, so the field cannot be typed in until "Change key": one letter by accident would replace the key.
 */
export function ApiKeyField({
  label = 'API Key',
  provider,
  value,
  onChange,
  placeholder,
  hint,
  disabled = false,
  first = true,
  check,
  onChecked,
  s
}: {
  label?: string
  /** Read out with the label, because several key fields share the word "API Key". */
  provider: string
  /** What was typed, or the mark of a stored key (shared/savedKey.ts). */
  value: string
  onChange: (value: string) => void
  placeholder: string
  hint?: string
  disabled?: boolean
  first?: boolean
  /** Provider id: adds "Check", a link to the page where keys are made, and focus when the field is empty. */
  check?: string
  /** The provider's answer about this very key: false = refused. */
  onChecked?: (key: string, ok: boolean | null) => void
  s: { label: CSSProperties; input: CSSProperties; hint: CSSProperties }
}): ReactElement {
  const id = useId()
  const [result, setResult] = useState<{ ok: boolean | null; message: string } | 'busy' | null>(null)
  // Only a field that was opened empty takes the focus, never one that is being cleared.
  const [startEmpty] = useState(() => !!check && !value)
  const input = useRef<HTMLInputElement>(null)
  const [changing, setChanging] = useState(false)
  /** "Remove key" was pressed once. */
  const [removing, setRemoving] = useState(false)
  const stored = isSavedKey(value)
  const locked = stored && !changing
  // An answer about a key that was changed in the meantime says nothing about the new one.
  const current = useRef(value)
  current.current = value
  const runCheck = async (): Promise<void> => {
    setResult('busy')
    const answer = await window.api.settings.checkKey(check!, value)
      .catch(() => ({ ok: null, message: 'The key could not be checked.' }))
    if (current.current !== value) return
    setResult(answer)
    onChecked?.(value, answer.ok)
  }
  const linkStyle: CSSProperties = { background: 'none', border: 'none', padding: '4px 0', color: 'var(--wsp-accent-light)', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' }
  return (
    <>
      <label htmlFor={id} style={first ? s.label : { ...s.label, marginTop: '8px' }}>{label}</label>
      <input
        id={id}
        ref={input}
        type={locked ? 'text' : 'password'}
        readOnly={locked}
        aria-invalid={result !== null && result !== 'busy' && result.ok === false}
        aria-label={label.includes(provider) ? label : `${provider} ${label}`}
        value={locked ? `Saved key${savedEnding(value) && `, ends in ${savedEnding(value)}`}` : stored ? '' : value}
        disabled={disabled}
        onChange={(e) => { setResult(null); setChanging(false); onChange(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && check && value.trim() && !(stored && changing) && result !== 'busy') void runCheck() }}
        autoFocus={startEmpty}
        placeholder={placeholder}
        style={s.input}
      />
      {stored && !disabled && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <button type="button" style={linkStyle} onClick={() => { setRemoving(false); setChanging(!changing); input.current?.focus() }}>
            {changing ? 'Keep the saved key' : 'Change key'}
          </button>
          {!changing && (
            <button
              type="button"
              style={{ ...linkStyle, color: 'var(--wsp-danger)' }}
              onBlur={() => setRemoving(false)}
              onClick={() => {
                if (!removing) return setRemoving(true)
                setRemoving(false)
                setResult(null)
                onChange('')
                input.current?.focus()
              }}
            >
              {removing ? 'Really remove?' : 'Remove key'}
            </button>
          )}
        </div>
      )}
      {check && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          {value.trim() && !(stored && changing) && (
            <button type="button" onClick={runCheck} disabled={result === 'busy'} style={linkStyle}>
              {result === 'busy' ? 'Checking…' : 'Check key'}
            </button>
          )}
          <button type="button" onClick={() => window.api.settings.openKeyPage(check)} style={linkStyle}>
            Get a key from {provider}
          </button>
          {result && result !== 'busy' && (
            <span role="status" style={{ fontSize: '12.5px', color: result.ok ? 'var(--wsp-success)' : result.ok === false ? 'var(--wsp-danger)' : 'inherit' }}>{result.message}</span>
          )}
        </div>
      )}
      {hint && <span style={s.hint}>{hint}</span>}
      <KeyStorageHint s={s} />
    </>
  )
}
