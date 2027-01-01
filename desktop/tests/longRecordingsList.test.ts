// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createElement } from 'react'
import { act, render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

/**
 * Which recordings of a long history are drawn, and where the keys go. All of that is decided in RecordingsPanel, so a row
 * is only its button here: jsdom needs seconds for the styles and icons of hundreds of real rows, and on a busy computer
 * these tests ran out of time. The real row, its button and its id are in RecordingsPanel.test.ts.
 */
vi.mock('../src/renderer/components/recordings/RecordingRow', async () => {
  const { createElement: h } = await import('react')
  return {
    RecordingRow: ({ rec, onHover }: { rec: { id: string; transcription?: string }; onHover: (on: boolean) => void }) =>
      h('button', { id: `recording-${rec.id}`, onFocus: () => onHover(true), onBlur: () => onHover(false) }, rec.transcription)
  }
})
import { RecordingsView } from '../src/renderer/components/recordings/RecordingsPanel'

const RECORDING = { id: 'rec-1', filename: 'recording-1.webm', filepath: '/tmp/recording-1.webm', timestamp: 1710000000000, duration: 12.5, status: 'completed' as const, provider: 'openai', size: 4096 }

function mockApi({ recordings }: { recordings: Record<string, unknown> }): void {
  // @ts-expect-error only what this view asks for
  window.api = {
    recordings: { onChanged: vi.fn(() => () => {}), ...recordings },
    settings: { load: vi.fn().mockResolvedValue({}) },
    conversation: { available: vi.fn().mockResolvedValue(true), state: vi.fn().mockResolvedValue({ active: false, startedAt: null }), onState: vi.fn(() => () => {}) }
  }
}

afterEach(() => {
  cleanup()
  // @ts-expect-error test cleanup of the global test double
  delete window.api
})

describe('RecordingsPanel — thousands of recordings', () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ ...RECORDING, id: `r${i}`, timestamp: RECORDING.timestamp - i * 1000, transcription: `note ${i}` }))
  const drawn = (): number => document.querySelectorAll('button[id^="recording-"]').length

  it('draws the first ones, and the next when the end comes near', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue(many) } })
    render(createElement(RecordingsView))
    await screen.findByText('note 0')
    expect(drawn()).toBe(100)
    expect(screen.getAllByText('250 recordings')).toHaveLength(2) // the numbers count all of them
    fireEvent.scroll(document.getElementById('recordings-list')!)
    expect(drawn()).toBe(200)
    fireEvent.click(screen.getByText('Show older recordings'))
    expect(drawn()).toBe(250)
    expect(screen.queryByText('Show older recordings')).toBeNull()
  })

  it('"End" goes to the last one, also when it was not drawn yet', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue(many) } })
    render(createElement(RecordingsView))
    await screen.findByText('note 0')
    const first = document.getElementById('recording-r0')!
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'End' })
    expect(document.activeElement!.id).toBe('recording-r249')
    expect(drawn()).toBe(100) // only the end, not everything before it
  })

  it('goes on above and below what is drawn, and "Home" goes back to the first', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue(many) } })
    render(createElement(RecordingsView))
    await screen.findByText('note 0')
    const press = (from: string, key: string): string => {
      const row = document.getElementById(from)!
      act(() => row.focus())
      fireEvent.keyDown(row, { key })
      return document.activeElement!.id
    }
    expect(press('recording-r99', 'ArrowDown')).toBe('recording-r100')
    press('recording-r0', 'End')
    expect(press('recording-r150', 'ArrowUp')).toBe('recording-r149')
    expect(press('recording-r149', 'Home')).toBe('recording-r0')
    expect(drawn()).toBe(100)
  })

  it('a new recording does not take the last one away from somebody who is at the end', async () => {
    let changed = (): void => {}
    const list = vi.fn().mockResolvedValue(many)
    mockApi({ recordings: { list, onChanged: vi.fn((heard: () => void) => { changed = heard; return () => {} }) } })
    render(createElement(RecordingsView))
    await screen.findByText('note 0')
    fireEvent.keyDown(document.getElementById('recording-r0')!, { key: 'End' })
    list.mockResolvedValue([{ ...RECORDING, id: 'new', timestamp: RECORDING.timestamp + 1000, transcription: 'a new one' }, ...many])
    act(() => changed())
    await waitFor(() => expect(screen.getAllByText('251 recordings')).toHaveLength(2))
    expect([drawn(), !!document.getElementById('recording-r150'), !!document.getElementById('recording-r249')]).toEqual([100, true, true])
  })

  it('shows newer recordings above the last ones', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue(many) } })
    render(createElement(RecordingsView))
    await screen.findByText('note 0')
    fireEvent.keyDown(document.getElementById('recording-r0')!, { key: 'End' })
    fireEvent.click(screen.getByText('Show newer recordings'))
    expect(document.getElementById('recording-r50')).toBeTruthy()
  })
})
