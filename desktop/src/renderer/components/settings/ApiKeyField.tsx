import { useId, type CSSProperties, type ReactElement } from 'react'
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
  s: { label: CSSProperties; input: CSSProperties; hint: CSSProperties }
}): ReactElement {
  const id = useId()
  return (
    <>
      <label htmlFor={id} style={first ? s.label : { ...s.label, marginTop: '8px' }}>{label}</label>
      <input
        id={id}
        type="password"
        aria-label={label.includes(provider) ? label : `${provider} ${label}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={s.input}
      />
      {hint && <span style={s.hint}>{hint}</span>}
      <KeyStorageHint s={s} />
    </>
  )
}
