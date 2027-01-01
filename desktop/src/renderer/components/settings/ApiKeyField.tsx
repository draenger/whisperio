import { useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { KeyStorageHint } from './KeyStorageHint'

/** One provider key: a label tied to its field, plus where the key is stored. */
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
        type="password"
        aria-invalid={result !== null && result !== 'busy' && result.ok === false}
        aria-label={label.includes(provider) ? label : `${provider} ${label}`}
        value={value}
        disabled={disabled}
        onChange={(e) => { setResult(null); onChange(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && check && value.trim() && result !== 'busy') void runCheck() }}
        autoFocus={startEmpty}
        placeholder={placeholder}
        style={s.input}
      />
      {check && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          {value.trim() && (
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
