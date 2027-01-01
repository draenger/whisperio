import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { MAX_DESCRIPTION, missingTemplates, type CleanupTemplate } from '../../../shared/cleanupTemplates'
import type { SettingsStyles } from './CleanupPanel'
import { Fold } from './controls'

function newTemplateId(): string {
  // crypto.randomUUID is available in every Electron renderer (Chromium-backed
  // window.crypto) — no fallback needed, unlike the Node-only fallbacks main-
  // process code sometimes needs for older runtimes.
  return `custom-${crypto.randomUUID()}`
}

/**
 * Editable list of on-demand cleanup templates (RecordingsPanel's Clean up
 * menu). Deliberately simple — name + prompt fields and add/remove, same
 * "flat list, no drag-reorder, no validation beyond non-empty" spirit as
 * SettingsForm.tsx's VocabularyEditor for custom terms — this is a rough-first
 * feature, not a template marketplace. Fully controlled: no internal list
 * state, every edit goes straight through `setTemplates`.
 */
export function CleanupTemplatesEditor({
  templates, setTemplates, goesTo, s, theme
}: {
  templates: CleanupTemplate[]
  setTemplates: (v: CleanupTemplate[]) => void
  /** Who a description is sent to. Empty while the user has to choose a key first. */
  goesTo: string
  s: SettingsStyles
  theme: Theme
}): ReactElement {
  const updateAt = (index: number, patch: Partial<CleanupTemplate>): void => {
    setTemplates(templates.map((t, i) => (i === index ? { ...t, ...patch } : t)))
  }
  const removeAt = (index: number): void => {
    setTemplates(templates.filter((_, i) => i !== index))
  }
  const latest = useRef(templates)
  latest.current = templates
  const list = useRef<HTMLDivElement>(null)
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  /** The one the AI has just written: its instruction is shown, to be checked. */
  const [written, setWritten] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const missing = missingTemplates(templates)
  const quiet: CSSProperties = {
    background: 'transparent', border: `1px solid ${theme.inputBorder}`, borderRadius: '6px', padding: '6px 12px',
    fontSize: '12px', fontWeight: 600, color: theme.accent, cursor: 'pointer', fontFamily: 'inherit'
  }
  const write = async (): Promise<void> => {
    setBusy(true)
    setProblem('')
    const result = await window.api.settings.writeTemplate(description, goesTo).catch(() => ({ ok: false as const, message: 'The instruction was not written. Please try again.' }))
    if (!alive.current) return
    setBusy(false)
    if (!result.ok) return setProblem(result.message)
    // The list may have been edited while the AI was writing.
    const id = newTemplateId()
    setWritten(id)
    setTemplates([...latest.current, { id, name: 'New style', prompt: result.prompt }])
    setDescription('')
    requestAnimationFrame(() => {
      const names = list.current?.querySelectorAll<HTMLInputElement>('input[aria-label="Template name"]')
      const last = names?.[names.length - 1]
      last?.focus()
      last?.select()
    })
  }
  const addTemplate = (): void => {
    setTemplates([...templates, { id: newTemplateId(), name: '', prompt: '' }])
  }

  return (
    <div
      ref={list}
      style={{
        marginTop: '4px',
        paddingTop: '14px',
        borderTop: `1px solid ${theme.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px'
      }}
    >
      <Fold title="Cleanup templates" note={templates.map((t) => t.name.trim()).filter(Boolean).join(', ') || 'none'} theme={theme}>
      <span style={s.hint}>
        Format-to-X presets offered in the recordings list&apos;s Clean up menu, alongside plain full/light cleanup.
      </span>

      {templates.map((t, i) => (
        <div
          key={t.id}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '10px',
            borderRadius: '8px',
            border: `1px solid ${theme.border}`,
            marginTop: '4px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <input
              type="text"
              value={t.name}
              onChange={(e) => updateAt(i, { name: e.target.value })}
              placeholder="Template name (e.g. Email)"
              aria-label="Template name"
              style={{ ...s.input, flex: 1 }}
            />
            <button
              onClick={() => removeAt(i)}
              title={`Remove "${t.name || 'template'}"`}
              aria-label={`Remove "${t.name || 'template'}"`}
              style={{
                background: 'transparent',
                border: `1px solid ${theme.border}`,
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '11px',
                fontWeight: 600,
                color: theme.danger,
                cursor: 'pointer',
                fontFamily: 'inherit',
                flexShrink: 0
              }}
            >
              Remove
            </button>
          </div>
          <Fold title="Instruction" startOpen={!t.prompt || t.id === written} theme={theme}>
            <textarea
              value={t.prompt}
              onChange={(e) => updateAt(i, { prompt: e.target.value })}
              rows={4}
              placeholder="Instruction the AI applies to the raw transcript…"
              aria-label={`Instruction for ${t.name || 'the new template'}`}
              style={s.textarea}
            />
          </Fold>
        </div>
      ))}

      <button
        onClick={addTemplate}
        style={{ ...quiet, alignSelf: 'flex-start', marginTop: '4px' }}
      >
        + Add template
      </button>

      {missing.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <span style={s.hint}>Ready-made:</span>
          {missing.map((t) => (
            <button key={t.id} type="button" title={t.prompt} onClick={() => setTemplates([...templates, t])} style={quiet}>
              + {t.name}
            </button>
          ))}
        </div>
      )}

      <label htmlFor="describe-style" style={{ ...s.label, marginTop: '8px' }}>Describe your own style</label>
      <textarea
        id="describe-style"
        value={description}
        maxLength={MAX_DESCRIPTION}
        onChange={(e) => setDescription(e.target.value)}
        rows={2}
        placeholder="e.g. A note for a patient file: symptoms, then what was agreed"
        style={s.textarea}
      />
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
        <button type="button" disabled={busy || !goesTo || !description.trim()} onClick={() => void write()} style={{ ...quiet, opacity: busy || !goesTo || !description.trim() ? 0.5 : 1 }}>
          {busy ? 'Writing…' : 'Write it with AI'}
        </button>
        <span style={s.hint}>
          {goesTo ? `Only this description goes to ${goesTo}. You can change what it writes.` : 'Choose below which key your server gets first.'}
        </span>
      </div>
      {problem && <span role="alert" style={{ fontSize: '12.5px', color: theme.danger }}>{problem}</span>}
      </Fold>
    </div>
  )
}
