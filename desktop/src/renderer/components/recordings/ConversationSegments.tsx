import { useState, useEffect, type ReactElement } from 'react'
import type { Theme } from '../../theme'
import { type RecordingEntry, speakerOrderOf, speakerDisplayName } from './recording'

/**
 * Group-conversation mode's "WHAT THEY SAID" section (see DetailView.swift on
 * the mobile app for the reference) — one row per SpeakerSegment with a
 * clickable speaker chip. Clicking a chip opens an inline rename input;
 * submitting persists the new name via recordings.renameSpeaker (main
 * process recomputes rec.transcription from the untouched segments), and the
 * local speakerNames override is applied immediately so the rename doesn't
 * wait on a full recordings reload.
 */
export function ConversationSegments({ theme, rec }: { theme: Theme; rec: RecordingEntry }): ReactElement {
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
            <div style={{ fontSize: 14.5, color: theme.text, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
              {seg.text}
            </div>
          </div>
        )
      })}
    </div>
  )
}
