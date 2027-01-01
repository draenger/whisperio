import { useState, useEffect, type CSSProperties, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { type RecordingEntry, speakerOrderOf, speakerDisplayName } from './recording'
import { NoteText } from './NoteText'

/**
 * Group-conversation mode's "WHAT THEY SAID" section (see DetailView.swift on
 * the mobile app for the reference) — one row per SpeakerSegment with a
 * clickable speaker chip. Clicking a chip opens an inline rename input;
 * submitting persists the new name via recordings.renameSpeaker (main
 * process recomputes rec.transcription from the untouched segments), and the
 * local speakerNames override is applied immediately so the rename doesn't
 * wait on a full recordings reload.
 *
 * "Correct the text" puts an Edit button under every turn; without it a long conversation is only text to read.
 */
export function ConversationSegments({ theme, button, rec, onTyping, onSave }: {
  theme: Theme
  button: CSSProperties
  rec: RecordingEntry
  onTyping: (by: 1 | -1) => void
  /** False when it was not saved. */
  onSave: (text: string, base: string, turn: number) => Promise<boolean>
}): ReactElement {
  const [correcting, setCorrecting] = useState(false)
  const segments = rec.segments ?? []
  const [names, setNames] = useState<Record<string, string>>(rec.speakerNames ?? {})
  const [editingSpeaker, setEditingSpeaker] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')

  useEffect(() => {
    setNames(rec.speakerNames ?? {})
  }, [rec.id, rec.speakerNames])

  const order = speakerOrderOf(segments)

  const startEdit = (speaker: string): void => {
    setEditingSpeaker(speaker)
    setDraftName(names[speaker] ?? '')
  }

  const commitEdit = async (speaker: string): Promise<void> => {
    const trimmed = draftName.trim()
    setEditingSpeaker(null)
    if (!trimmed || trimmed === names[speaker]) return
    setNames((prev) => ({ ...prev, [speaker]: trimmed }))
    await window.api.recordings.renameSpeaker(rec.id, speaker, trimmed)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="conversation-segments">
      {rec.status === 'completed' && (
        <button style={{ ...button, alignSelf: 'flex-start', padding: '5px 11px', fontSize: 12 }} onClick={() => setCorrecting(!correcting)}>
          {correcting ? 'Done' : 'Correct the text'}
        </button>
      )}
      {segments.map((seg, i) => {
        const label = speakerDisplayName(seg.speaker, names, order)
        const isEditing = editingSpeaker === seg.speaker
        return (
          <div key={`${seg.speaker}-${i}-${seg.start}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {isEditing ? (
              <input
                autoFocus
                aria-label="Speaker name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={() => commitEdit(seg.speaker)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdit(seg.speaker)
                  if (e.key === 'Escape') setEditingSpeaker(null)
                }}
                style={{
                  width: 140,
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.04em',
                  textTransform: 'uppercase',
                  color: theme.accentInk,
                  background: theme.accent,
                  border: 'none',
                  borderRadius: 999,
                  padding: '3px 10px'
                }}
              />
            ) : (
              <button
                onClick={() => startEdit(seg.speaker)}
                title="Rename speaker"
                style={{
                  alignSelf: 'flex-start',
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '.04em',
                  textTransform: 'uppercase',
                  color: theme.accentInk,
                  background: theme.accent,
                  border: 'none',
                  borderRadius: 999,
                  padding: '3px 10px',
                  cursor: 'pointer',
                  fontFamily: 'var(--wsp-font-sans)'
                }}
                data-testid={`speaker-chip-${seg.speaker}`}
              >
                {label}
              </button>
            )}
            <NoteText theme={theme} button={button} text={seg.text} originalText={seg.originalText} turnOf={label} canEdit={correcting} onTyping={onTyping} onSave={(text, base) => onSave(text, base, i)} />
          </div>
        )
      })}
    </div>
  )
}
