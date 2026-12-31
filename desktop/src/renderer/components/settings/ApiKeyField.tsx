import { useId, useState, type CSSProperties, type ReactElement } from 'react'
import { KeyStorageHint } from './KeyStorageHint'

/** One provider key: a label tied to its field, plus where the key is stored. */
export function ApiKeyField({
  label = 'API Key',
  provider,
  value,
  onChange,
  placeholder,
  hint,
  first = true,
  check,
  s
}: {
  label?: string
  /** Read out with the label, because several key fields share the word "API Key". */
  provider: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  hint?: string
  first?: boolean
  /** Provider id: adds "Check", a link to the page where keys are made, and focus when the field is empty. */
  check?: string
  s: { label: CSSProperties; input: CSSProperties; hint: CSSProperties }
}): ReactElement {
  const id = useId()
  const [result, setResult] = useState<{ ok: boolean; message: string } | 'busy' | null>(null)
  // Only a field that was opened empty takes the focus, never one that is being cleared.
  const [startEmpty] = useState(() => !!check && !value)
  const runCheck = async (): Promise<void> => {
    setResult('busy')
    try {
      setResult(await window.api.settings.checkKey(check!, value))
    } catch {
      setResult({ ok: false, message: 'The key could not be checked.' })
    }
  }
  const linkStyle: CSSProperties = { background: 'none', border: 'none', padding: '4px 0', color: 'var(--wsp-accent-light)', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' }
  return (
    <>
      <label htmlFor={id} style={first ? s.label : { ...s.label, marginTop: '8px' }}>{label}</label>
      <input
        id={id}
        type="password"
        aria-label={label.includes(provider) ? label : `${provider} ${label}`}
        value={value}
        onChange={(e) => { setResult(null); onChange(e.target.value) }}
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
            <span role="status" style={{ fontSize: '12.5px', color: result.ok ? 'var(--wsp-success)' : 'var(--wsp-danger)' }}>{result.message}</span>
          )}
        </div>
      )}
      {hint && <span style={s.hint}>{hint}</span>}
      <KeyStorageHint s={s} />
    </>
  )
}
