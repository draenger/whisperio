import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { mimeOf, refusedByContent, refusedByName, SOUND_ENDINGS, soundKind } from '../../../shared/soundFile'
import { friendlyError } from '../../../shared/errorText'
import { soundSeconds } from '../../audio/soundSeconds'
import type { Theme } from '../../theme'

/** So far only tried there. */
export const takesFiles = (): boolean => /Win/i.test(navigator.platform)

/** Reads the file, which can be gone by now, and gives the id of the new recording. Throws a sentence for the person. */
export async function addFile(file: File): Promise<string> {
  const refused = refusedByName(file.name, file.size)
  if (refused) throw new Error(refused)
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new Error('The file could not be read. It may have been moved, deleted or opened by another program.')
  }
  const head = new Uint8Array(bytes)
  const wrong = refusedByContent(head)
  if (wrong) throw new Error(wrong)
  const kind = soundKind(head)
  const seconds = await soundSeconds(bytes, kind ? mimeOf(kind) : '')
  try {
    return (await window.api.recordings.addFile(bytes, seconds)).id
  } catch (err) {
    throw new Error(`The file was not added to the history. ${friendlyError(err instanceof Error ? err.message : '')}`.trim())
  }
}

const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') === true

/** The button, and the whole window as a place to drop a file on. */
export function TranscribeFile({ busy, onFile, onError, style, theme }: {
  busy: boolean
  onFile: (file: File) => void
  onError: (message: string) => void
  style: CSSProperties
  theme: Theme
}): ReactElement {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (files: FileList | null | undefined): void => {
    if (!files?.length) return
    if (busy) onError('One file is being transcribed. Wait until it is done.')
    else if (files.length > 1) onError('One file at a time, please.')
    else onFile(files[0])
  }
  const latest = useRef(take)
  latest.current = take

  useEffect(() => {
    let inside = 0 // every element on the way says that the file came and went
    const enter = (e: DragEvent): void => { if (hasFiles(e)) { inside++; setOver(true) } }
    const leave = (e: DragEvent): void => { if (hasFiles(e) && --inside <= 0) { inside = 0; setOver(false) } }
    const move = (e: DragEvent): void => { if (hasFiles(e)) e.preventDefault() }
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      inside = 0
      setOver(false)
      latest.current(e.dataTransfer?.files)
    }
    const all = [['dragenter', enter], ['dragleave', leave], ['dragover', move], ['drop', drop]] as const
    for (const [name, listener] of all) window.addEventListener(name, listener)
    return () => { for (const [name, listener] of all) window.removeEventListener(name, listener) }
  }, [])

  return (
    <>
      <button type="button" disabled={busy} onClick={() => input.current?.click()} style={style} title="mp3, m4a, wav or ogg, up to 25 MB. It goes to the provider that you dictate with.">
        Transcribe a file
      </button>
      <input
        ref={input}
        type="file"
        accept={SOUND_ENDINGS.join(',')}
        aria-label="Sound file"
        hidden
        onChange={(e) => {
          take(e.target.files)
          e.target.value = '' // so that the same file can be chosen again
        }}
      />
      {over && (
        <div style={{ position: 'fixed', inset: 8, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', borderRadius: 12, border: `2px dashed ${theme.accent}`, background: theme.bg, opacity: 0.92, color: theme.text, fontSize: 14, fontWeight: 600 }}>
          Drop the file to transcribe it
        </div>
      )}
    </>
  )
}
