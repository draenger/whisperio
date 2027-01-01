export interface BarHintInfo {
  /** Empty when no hotkey works. */
  stopHotkey: string
  /** The hotkey is held down while speaking. */
  hold?: boolean
  conversation?: boolean
  command?: boolean
  /** Enter follows the text. */
  sends?: boolean
  /** Escape gives the recording up. False when another program holds the key. */
  canCancel?: boolean
  /** Seconds until the silence ends the recording. */
  endsIn?: number | null
  /** The text is pasted while the person speaks. */
  live?: boolean
}

/** The line under the recording bar. In two parts, so that a long hotkey never pushes the second one out. */
export function barHint(info: BarHintInfo): { finish: string; cancel: string } {
  if (info.endsIn) return { finish: `Silence: ends in ${info.endsIn} s`, cancel: 'speak to go on' }
  const cancel = info.canCancel ? (info.live ? 'Esc to stop' : 'Esc to cancel') : ''
  if (info.conversation) return { finish: 'Stop saves it to your recordings', cancel }
  const key = info.stopHotkey ? `${info.hold ? 'Release ' : ''}${info.stopHotkey}` : 'Stop'
  return { finish: `${key} to ${info.command ? 'rewrite the clipboard' : info.sends ? 'finish, then Enter' : info.live ? 'finish, pastes as you speak' : 'finish'}`, cancel }
}
