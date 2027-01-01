import { type ReactElement } from 'react'
import { type Theme, tint } from '../../theme'
import { makeStyles } from './styles'
import { Fold } from './controls'

// Built-in seed vocabulary shown as removable/restorable chips. Mirror of
// DEFAULT_VOCABULARY_TERMS in src/main/settingsManager.ts (the source of truth
// for what is actually sent to the providers). Keep the two lists in sync.
const DEFAULT_VOCABULARY_TERMS: string[] = [
  'git', 'GitHub', 'npm', 'yarn', 'pnpm', 'pip', 'Docker', 'Kubernetes', 'kubectl',
  'TypeScript', 'JavaScript', 'React', 'Next.js', 'Node.js', 'VS Code', 'API', 'CLI',
  'SSH', 'YAML', 'JSON', 'REST', 'GraphQL', 'webpack', 'ESLint', 'Prettier',
  'PostgreSQL', 'MongoDB', 'Redis', 'AWS', 'Azure', 'Terraform', 'CI/CD', 'DevOps',
  'localhost', 'regex', 'boolean', 'middleware', 'endpoint', 'repository', 'README',
  'Vite', 'Vitest', 'Electron', 'Python', 'FastAPI', 'Whisper', 'OpenAI'
]

export function VocabularyEditor({
  vocabulary, setVocabulary,
  removedDefaultVocabulary, setRemovedDefaultVocabulary,
  s, theme
}: {
  vocabulary: string
  setVocabulary: (v: string) => void
  removedDefaultVocabulary: string[]
  setRemovedDefaultVocabulary: (v: string[]) => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const removedSet = new Set(removedDefaultVocabulary.map((t) => t.toLowerCase()))
  const activeDefaults = DEFAULT_VOCABULARY_TERMS.filter((t) => !removedSet.has(t.toLowerCase()))
  const removedDefaults = DEFAULT_VOCABULARY_TERMS.filter((t) => removedSet.has(t.toLowerCase()))
  const customTerms = vocabulary.split(',').map((t) => t.trim()).filter(Boolean)

  const softDeleteDefault = (term: string): void => {
    if (removedSet.has(term.toLowerCase())) return
    setRemovedDefaultVocabulary([...removedDefaultVocabulary, term])
  }
  const restoreDefault = (term: string): void => {
    setRemovedDefaultVocabulary(removedDefaultVocabulary.filter((t) => t.toLowerCase() !== term.toLowerCase()))
  }
  const restoreAllDefaults = (): void => setRemovedDefaultVocabulary([])
  const removeCustom = (term: string): void => {
    setVocabulary(customTerms.filter((t) => t.toLowerCase() !== term.toLowerCase()).join(', '))
  }

  const chip = (opts: { key: string; label: string; onAction: () => void; symbol: string; ghost?: boolean; title: string }): ReactElement => (
    <span key={opts.key} style={{
      display: 'inline-flex', alignItems: 'center', gap: '5px',
      padding: '1px 2px 1px 9px', borderRadius: '6px',
      background: opts.ghost ? 'transparent' : theme.inputBg,
      border: `1px solid ${opts.ghost ? tint(theme.border, 38) : theme.inputBorder}`,
      fontSize: '12px', color: opts.ghost ? theme.textMuted : theme.text,
      fontFamily: 'var(--wsp-font-sans)', opacity: opts.ghost ? 0.7 : 1
    }}>
      {opts.label}
      <button onClick={opts.onAction} title={opts.title} aria-label={opts.title}
        style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: theme.textMuted, fontSize: '14px', lineHeight: 1, width: '24px', height: '24px', padding: 0, fontFamily: 'var(--wsp-font-sans)' }}>
        {opts.symbol}
      </button>
    </span>
  )

  return (
    <>
      <label htmlFor="custom-vocabulary" style={s.label}>Your Terms</label>
      <textarea id="custom-vocabulary" value={vocabulary} onChange={(e) => setVocabulary(e.target.value)} rows={2} placeholder="Add your own comma-separated terms..." style={s.textarea} />
      <span style={s.hint}>Comma-separated terms added on top of the default ones below.</span>
      {customTerms.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
          {customTerms.map((term) => chip({ key: `c-${term}`, label: term, onAction: () => removeCustom(term), symbol: '×', title: `Remove "${term}"` }))}
        </div>
      )}
      <Fold title="Default terms" note={`${activeDefaults.length} technical words`} theme={theme}>
      <span style={s.hint}>Built-in terms for better recognition. Remove any you don&apos;t need — they can be restored anytime. Your own server gets only Your Terms.</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
        {activeDefaults.map((term) => chip({ key: `d-${term}`, label: term, onAction: () => softDeleteDefault(term), symbol: '×', title: `Remove "${term}"` }))}
        {activeDefaults.length === 0 && <span style={s.hint}>All default terms removed.</span>}
      </div>

      {removedDefaults.length > 0 && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '12px' }}>
            <div style={s.label}>Removed ({removedDefaults.length})</div>
            <button onClick={restoreAllDefaults}
              style={{ background: 'transparent', border: `1px solid ${theme.inputBorder}`, borderRadius: '6px', padding: '4px 10px', fontSize: '11px', fontWeight: 600, color: theme.accent, cursor: 'pointer', fontFamily: 'var(--wsp-font-sans)' }}>
              Restore defaults
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
            {removedDefaults.map((term) => chip({ key: `r-${term}`, label: term, onAction: () => restoreDefault(term), symbol: '↺', ghost: true, title: `Restore "${term}"` }))}
          </div>
        </>
      )}
      </Fold>
    </>
  )
}
