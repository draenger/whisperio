/** 'changed' = another window wrote on this page; saving stops, so that its text stays. */
export type SaveState = 'saved' | 'saving' | 'failed' | 'changed'

const PAUSE_MS = 300
const RETRY_MS = 3000

/**
 * Saves a text while it is being typed: the first change at once, the next ones as soon as the last save is done and
 * a short pause is over. So a program that is killed loses a fraction of a second, and the disk is not busy all the time.
 */
export class PageSaver {
  private wanted: string
  private sent: string
  private busy = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private state: SaveState = 'saved'

  constructor(
    private readonly save: (text: string, base: string) => Promise<'saved' | 'changed'>,
    private stored: string,
    private readonly onState: (state: SaveState) => void
  ) {
    this.wanted = this.sent = stored
  }

  /** Nothing here that is not on the disk. */
  get clean(): boolean { return this.wanted === this.stored && this.busy === 0 }

  change(text: string): void {
    this.wanted = text
    if (this.state === 'changed') return
    if (this.clean) this.show('saved')
    else if (this.state !== 'failed') this.show('saving')
    if (this.busy === 0 && this.timer === undefined) void this.send()
  }

  /** The window or the page is going away: everything that is left goes out now. */
  flush(): void {
    if (this.state !== 'changed') void this.send()
  }

  private show(state: SaveState): void {
    if (state === this.state) return
    this.state = state
    this.onState(state)
  }

  private async send(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const text = this.wanted
    if (text === this.sent) return
    const base = this.sent // what the disk has once the saves before this one are through
    this.sent = text
    this.busy++
    let result: 'saved' | 'changed' | 'failed'
    try {
      result = await this.save(text, base)
    } catch {
      result = 'failed'
    }
    this.busy--
    if (result === 'saved') this.stored = text
    if (this.busy > 0) return
    if (result === 'changed') return this.show('changed')
    this.sent = this.stored
    if (result === 'failed') this.show('failed')
    else this.show(this.clean ? 'saved' : 'saving')
    if (!this.clean) this.timer = setTimeout(() => void this.send(), result === 'failed' ? RETRY_MS : PAUSE_MS)
  }
}
