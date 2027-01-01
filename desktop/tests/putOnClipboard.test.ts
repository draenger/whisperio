import { describe, it, expect, vi } from 'vitest'
import { putOnClipboard } from '../src/main/dictation/putOnClipboard'

const wait = async (): Promise<void> => {}

describe('putOnClipboard', () => {
  it('waits for a program that holds the clipboard for a moment', async () => {
    let held = 2
    let text = 'OLD'
    const cb = { readText: () => text, writeText: vi.fn((t: string) => { if (held-- <= 0) text = t }) }
    expect(await putOnClipboard(cb, 'spoken', wait)).toBe(true)
    expect(cb.writeText).toHaveBeenCalledTimes(3)
  })

  it('says no when the old text is still there, and gives up', async () => {
    const cb = { readText: () => 'OLD', writeText: vi.fn() }
    expect(await putOnClipboard(cb, 'spoken', wait)).toBe(false)
    expect(cb.writeText.mock.calls.length).toBeLessThan(10)
  })

  it.each(['one\ntwo', 'a\0b', 'half \ud83d of a smiley', 'zażółć 👻'])('does not take what Windows changes for a loss: %j', async (spoken) => {
    let text = ''
    const cb = { readText: () => text, writeText: (t: string) => { text = t.replace(/\0/g, '').replace(/\n/g, '\r\n').replace(/[\ud800-\udbff](?![\udc00-\udfff])/g, '\ufffd') } }
    expect(await putOnClipboard(cb, spoken, wait)).toBe(true)
  })
})
