import { describe, expect, it, vi } from 'vitest'
import { findPauses } from '../src/renderer/audio/speechPauses'
import { startLivePieces } from '../src/renderer/audio/livePieces'

const ms = (length: number, db: number): number[] => Array.from({ length: length / 50 }, () => db)
const SPEECH = -25
const ROOM = -70

describe('where a running dictation is cut', () => {
  it('in a pause after enough speech, never inside a sentence', () => {
    const p = findPauses()
    expect(p.heard(ms(3000, SPEECH))).toBe(false)
    expect(p.heard(ms(900, ROOM))).toBe(false) // too short a piece
    expect(p.heard(ms(2000, SPEECH))).toBe(false)
    expect(p.heard(ms(400, ROOM))).toBe(false) // a breath
    expect(p.heard(ms(2000, SPEECH))).toBe(false)
    expect(p.heard(ms(800, ROOM))).toBe(true)
    expect(p.heard(ms(60_000, ROOM))).toBe(false) // nothing new to send
  })

  it('finds no pause in steady noise, so nothing is cut through a word', () => {
    const p = findPauses()
    for (let i = 0; i < 20; i++) expect(p.heard([...ms(3000, -20), ...ms(1000, -28)])).toBe(false)
  })

  it('hears also one short word in the last piece, and a quiet voice in a quiet room', () => {
    const p = findPauses()
    p.heard([...ms(4000, SPEECH), ...ms(800, ROOM)])
    expect(p.sound()).toBe(false)
    p.heard([...ms(1000, ROOM), ...ms(150, SPEECH)])
    expect(p.sound()).toBe(true)
    expect(findPauses().heard([...ms(4000, -48), ...ms(800, ROOM)])).toBe(true)
  })
})

describe('the pieces', () => {
  const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  function setup(send: (piece: Blob) => Promise<string>): { live: ReturnType<typeof startLivePieces>; say: () => Promise<void>; order: string[]; names: (blobs: Blob[]) => Promise<string[]> } {
    let n = 0
    const order: string[] = []
    const live = startLivePieces(() => {
      const name = `p${++n}`
      order.push(`start ${name}`)
      return { stop: async () => { order.push(`stop ${name}`); return new Blob([name]) } }
    }, send)
    return {
      live, order,
      say: async () => { live.heard([...ms(4000, SPEECH), ...ms(800, ROOM)]); await flush(); await new Promise((r) => setTimeout(r)) },
      names: (blobs) => Promise.all(blobs.map((b) => b.text()))
    }
  }

  it('go one after the other, and the next one is recorded before the last one stops', async () => {
    const send = vi.fn(async (piece: Blob) => `text of ${await piece.text()}`)
    const { live, say, order, names } = setup(send)
    await say()
    await say()
    expect(order).toEqual(['start p1', 'start p2', 'stop p1', 'start p3', 'stop p2'])
    live.heard(ms(1000, SPEECH))
    const rest = await live.rest()
    expect(rest.said).toEqual(['text of p1', 'text of p2'])
    expect(await names(rest.owed)).toEqual(['p3'])
  })

  it('nothing is owed when the last piece is only silence', async () => {
    const { live, say } = setup(async () => 'text')
    await say()
    expect(await live.rest()).toEqual({ said: ['text'], owed: [] })
  })

  it('after a failure nothing more is sent, and that piece and all after it are owed, in order', async () => {
    const send = vi.fn().mockResolvedValueOnce('one').mockRejectedValue(new Error('offline'))
    const { live, say, names } = setup(send)
    await say()
    await say()
    await say()
    await say()
    expect(send).toHaveBeenCalledTimes(2)
    const rest = await live.rest()
    expect(rest.said).toEqual(['one'])
    expect(await names(rest.owed)).toEqual(['p2', 'p3'])
  })

  it('what is said after a failure is owed too, also in a part that ends with a pause', async () => {
    const { live, say, names } = setup(async () => { throw new Error('offline') })
    await say()
    await say() // after the failure nothing is cut any more: this is in p2
    live.heard(ms(3000, ROOM))
    expect(await names((await live.rest()).owed)).toEqual(['p1', 'p2'])
  })

  it('a piece that is on its way when the recording ends is owed, unless its text was taken', async () => {
    let answer: { give: (text: string) => void; fail: (err: Error) => void }
    const send = (): Promise<string> => new Promise((give, fail) => { answer = { give, fail } })
    const stopped = setup(send)
    await stopped.say()
    stopped.live.end()
    const rest = stopped.live.rest()
    answer!.fail(new Error('This dictation is over.'))
    expect(await stopped.names((await rest).owed)).toEqual(['p1'])

    const taken = setup(send)
    await taken.say()
    taken.live.end()
    const other = taken.live.rest()
    answer!.give('just in time')
    expect(await other).toEqual({ said: ['just in time'], owed: [] })
  })
})
