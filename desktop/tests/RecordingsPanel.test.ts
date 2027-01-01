// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createElement } from 'react'
import { act, render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { RecordingsView } from '../src/renderer/components/recordings/RecordingsPanel'
import { keepPage, openPage, PageSaver } from '../src/renderer/components/recordings/pageSaver'
import { dayName } from '../src/renderer/components/recordings/recording'

/**
 * ROUGH-FIRST on-demand cleanup (v1.4 PR2): renderer coverage for
 * RecordingsPanel's "Clean up" action.
 *
 * No JSX here (plain createElement calls) — same convention as
 * tests/CleanupPanel.test.ts and tests/ThemeContext.test.ts: this repo's
 * *.test.ts files don't have the React JSX runtime wired up.
 *
 * src/renderer/**\/*.tsx is excluded from the coverage gate (vitest.config.ts),
 * but this still exercises the real render + IPC-call + fail-soft-hint
 * behavior rather than just typechecking it.
 */

const RECORDING = {
  id: 'rec-1',
  filename: 'recording-1.webm',
  filepath: '/tmp/recording-1.webm',
  timestamp: 1710000000000,
  duration: 12.5,
  status: 'completed' as const,
  provider: 'openai',
  transcription: 'um so like we need to finish the report by friday',
  size: 4096
}

const TEMPLATES = [{ id: 't1', name: 'Notes', prompt: 'Reformat as bullet notes.' }]

URL.createObjectURL = () => 'blob:test'
URL.revokeObjectURL = () => {}

function mockApi(overrides: Partial<Record<string, unknown>> = {}): {
  cleanup: ReturnType<typeof vi.fn>
  deleteByDate: ReturnType<typeof vi.fn>
} {
  const cleanup = vi.fn()
  const deleteByDate = vi.fn().mockResolvedValue(undefined)
  const api = {
    recordings: {
      list: vi.fn().mockResolvedValue([{ ...RECORDING }]),
      getAudio: vi.fn().mockResolvedValue(new Uint8Array(4)),
      delete: vi.fn().mockResolvedValue(true),
      deleteAll: vi.fn().mockResolvedValue(undefined),
      deleteByDate,
      reprocess: vi.fn().mockResolvedValue(null),
      editText: vi.fn(async (_id: string, text: string, base: string) => ({ ...RECORDING, transcription: text, editedAt: 5, ...(text === RECORDING.transcription ? {} : { originalText: RECORDING.transcription }), base })),
      cleanup,
      onChanged: vi.fn(() => () => {}),
      ...((overrides.recordings as Record<string, unknown>) ?? {})
    },
    settings: {
      load: vi.fn().mockResolvedValue({ cleanupMode: 'full', cleanupTemplates: TEMPLATES }),
      ...((overrides.settings as Record<string, unknown>) ?? {})
    },
    dictation: { requestStop: vi.fn() },
    conversation: {
      available: vi.fn().mockResolvedValue(true),
      start: vi.fn().mockResolvedValue(true),
      state: vi.fn().mockResolvedValue({ active: false, startedAt: null }),
      onState: vi.fn(() => () => {}),
      ...((overrides.conversation as Record<string, unknown>) ?? {})
    }
  }
  // @ts-expect-error minimal test double — only the methods this panel calls are exercised
  window.api = api
  return { cleanup, deleteByDate }
}

/** From the menu of the (only) day. */
async function pickDay(label: string): Promise<void> {
  fireEvent.click(await screen.findByText('More'))
  fireEvent.click(screen.getByText(label))
}

async function openDetail(): Promise<void> {
  await waitFor(() => expect(screen.getByText(/we need to finish the report/)).toBeTruthy())
  fireEvent.click(screen.getByText(/we need to finish the report/))
  await waitFor(() => expect(screen.getByText('Clean up')).toBeTruthy())
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true
  })
})

afterEach(() => {
  cleanup()
  // @ts-expect-error test cleanup of the global test double
  delete window.api
})

describe('RecordingsPanel — save to a file', () => {
  it('saves one note or a whole day, and says when it did not work', async () => {
    const saveToFile = vi.fn().mockResolvedValue('saved')
    mockApi({ recordings: { saveToFile } })
    render(createElement(RecordingsView))
    await pickDay('Save this day')
    expect(saveToFile.mock.calls[0][0]).toEqual({ day: expect.stringMatching(/^2024-03-\d\d$/) })
    await screen.findByText('Saved')
    expect(screen.getByRole('button', { name: /^Saved, .*Mar 2024$/ })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('The file was saved.')
    await openDetail()
    saveToFile.mockResolvedValue('cancelled')
    fireEvent.click(screen.getByText('Save to file'))
    expect(saveToFile).toHaveBeenLastCalledWith({ id: 'rec-1' })
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
    for (const [answer, message] of [['failed', 'The file was not saved'], ['empty', 'There is no text to save'], [new Error('locked'), 'nothing was saved']] as const) {
      if (answer instanceof Error) saveToFile.mockRejectedValue(answer)
      else saveToFile.mockResolvedValue(answer)
      fireEvent.click(screen.getByText('Save to file'))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(message))
      expect(screen.queryByText(/Saved/)).toBeNull()
    }
  })

  it('does not go on saying "Saved" when the next try fails', async () => {
    const saveToFile = vi.fn().mockResolvedValueOnce('saved').mockResolvedValueOnce('failed')
    mockApi({ recordings: { saveToFile } })
    render(createElement(RecordingsView))
    await pickDay('Save this day')
    fireEvent.click(await screen.findByText('Saved'))
    fireEvent.click(screen.getByText('Save this day'))
    await screen.findByRole('alert')
    expect(screen.queryByText('Saved')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('says "Saved" on the button of a note for a moment', async () => {
    mockApi({ recordings: { saveToFile: vi.fn().mockResolvedValue('saved') } })
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Save to file'))
    await screen.findByText('✓ Saved')
    await screen.findByText('Save to file', {}, { timeout: 3000 })
  })

  it('offers no file for a recording that failed', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, status: 'failed', error: 'It did not work' }]) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('It did not work'))
    await screen.findByText('Recording detail')
    expect(screen.queryByText('Save to file')).toBeNull()
  })

  it('offers no file for a day without text', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, transcription: ' ' }]) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('More'))
    screen.getByText('Delete this day')
    expect(screen.queryByText('Save this day')).toBeNull()
  })
})

describe('RecordingsPanel — re-transcribe with another engine', () => {
  it('offers the engines by name and sends the picked one', async () => {
    const reprocess = vi.fn().mockResolvedValue(null)
    const engines = vi.fn().mockResolvedValue([{ id: 'parakeet', label: 'On-device', on: true, goesTo: null }, { id: 'groq', label: 'Groq', on: false, goesTo: 'Groq' }])
    mockApi({ recordings: { reprocess, engines } })
    render(createElement(RecordingsView))
    await openDetail()
    const arrow = screen.getByLabelText('Transcribe again with another provider')
    fireEvent.click(arrow)
    const [first, second] = await screen.findAllByRole('menuitem')
    expect(engines).toHaveBeenCalledWith('rec-1')
    expect(first.textContent).toBe('On-deviceThe audio stays on this computer')
    expect(second.textContent).toBe('GroqThe audio goes to Groqturned off')
    await waitFor(() => expect(document.activeElement).toBe(first))
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByText('Transcribe again')).toBeTruthy() // Escape closed the menu, not the recording
    fireEvent.click(arrow)
    fireEvent.click(await screen.findByText('Groq'))
    await waitFor(() => expect(reprocess).toHaveBeenCalledWith('rec-1', null, 'groq'))
  })

  it('moves to the left when there is no room on the right, but never out of the window', async () => {
    mockApi({ recordings: { engines: vi.fn().mockResolvedValue([{ id: 'openai', label: 'OpenAI', on: true }]) } })
    render(createElement(RecordingsView))
    await openDetail()
    const arrow = screen.getByLabelText('Transcribe again with another provider')
    fireEvent.click(arrow)
    expect((await screen.findByRole('menu')).style.left).toBe('0px')
    fireEvent.click(arrow)
    arrow.getBoundingClientRect = () => ({ left: window.innerWidth - 100 }) as DOMRect
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260)
    fireEvent.click(arrow)
    expect((await screen.findByRole('menu')).style.left).toBe('-176px')
    fireEvent.click(arrow)
    // Big text in a narrow window: there is hardly any room on the left either.
    arrow.getBoundingClientRect = () => ({ left: 100 }) as DOMRect
    vi.stubGlobal('innerWidth', 300)
    fireEvent.click(arrow)
    expect((await screen.findByRole('menu')).style.left).toBe('-76px')
    vi.unstubAllGlobals()
    width.mockRestore()
  })

  it('says what to do when no engine is ready', async () => {
    mockApi({ recordings: { engines: vi.fn().mockResolvedValue([]) } })
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByLabelText('Transcribe again with another provider'))
    expect((await screen.findByRole('menu')).textContent).toContain('Add a key in Settings')
  })
})

describe('RecordingsPanel — room for audio', () => {
  it('says from which day the oldest audio is deleted, and nothing when there is room', async () => {
    mockApi({ recordings: { roomMadeFrom: vi.fn().mockResolvedValue(new Date(2030, 2, 9, 12).getTime()) } })
    render(createElement(RecordingsView))
    expect((await screen.findByTestId('space-notice')).textContent).toMatch(/Above 2 GB Whisperio deletes the oldest\s+audio to make room, but not before 9 March\. The\s+texts stay/)
    cleanup()
    mockApi({ recordings: { roomMadeFrom: vi.fn().mockResolvedValue(null) } })
    render(createElement(RecordingsView))
    await screen.findByText(/^Latest first/)
    expect(screen.queryByTestId('space-notice')).toBeNull()
  })
})

describe('RecordingsPanel — summary of a day', () => {
  const digest = { text: 'You planned the report.', at: 1, by: 'OpenAI', from: ['rec-1'] }

  it('says who gets the text and waits for a yes', async () => {
    const summarizeDay = vi.fn().mockResolvedValue({ status: 'confirm', recipient: 'OpenAI', count: 1 })
    mockApi({ recordings: { summarizeDay, digests: vi.fn().mockResolvedValue({}) } })
    render(createElement(RecordingsView))
    const start = await screen.findByText('Summarize day')
    expect(summarizeDay).not.toHaveBeenCalled() // never by itself
    fireEvent.click(start)
    const ask = await screen.findByRole('alertdialog')
    expect(ask.textContent).toContain('The text of 1 recording from this day will be sent to OpenAI')
    expect(document.activeElement).toBe(within(ask).getByText('Cancel'))
    expect(document.getElementById(ask.getAttribute('aria-describedby')!)?.textContent).toContain('sent to OpenAI') // read out with the name
    fireEvent.click(within(ask).getByText('Cancel'))
    expect(screen.queryByTestId('day-summary')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Summarize day')))
    fireEvent.click(screen.getByText('Summarize day'))
    fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' })
    expect(screen.queryByTestId('day-summary')).toBeNull()
    expect(summarizeDay.mock.calls.every((call) => call[1] === undefined)).toBe(true)

    fireEvent.click(screen.getByText('Summarize day'))
    summarizeDay.mockResolvedValue({ status: 'done', digest })
    fireEvent.click(await screen.findByText('Send to OpenAI'))
    expect(await screen.findByText('You planned the report.')).toBeTruthy()
    expect(summarizeDay.mock.calls.at(-1)![1]).toBe('OpenAI')
    expect(screen.getByText(/Written by AI \(OpenAI\)/)).toBeTruthy()
  })

  it('shows a summary made earlier, tells about newer recordings, and removes it', async () => {
    const day = new Date(RECORDING.timestamp)
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    const digests = vi.fn().mockResolvedValue({ [key]: { ...digest, from: [] } })
    const deleteDigest = vi.fn().mockResolvedValue(undefined)
    mockApi({ recordings: { digests, deleteDigest } })
    render(createElement(RecordingsView))
    expect(await screen.findByText(/1 newer recording is not in it/)).toBeTruthy()
    expect(screen.queryByText('Summarize day')).toBeNull()
    digests.mockResolvedValue({})
    fireEvent.click(screen.getByText('Remove'))
    await waitFor(() => expect(screen.queryByTestId('day-summary')).toBeNull())
    expect(deleteDigest).toHaveBeenCalledWith(key)
  })

  it('sorts a day with the same question first, and runs the sorting, not a summary, after a yes', async () => {
    const sortDay = vi.fn().mockResolvedValue({ status: 'confirm', recipient: 'OpenAI', count: 1 })
    const summarizeDay = vi.fn()
    mockApi({ recordings: { sortDay, summarizeDay, digests: vi.fn().mockResolvedValue({}) } })
    render(createElement(RecordingsView))
    await pickDay('Sort with AI')
    await screen.findByRole('alertdialog')
    sortDay.mockResolvedValue({ status: 'done', sorted: 1 })
    fireEvent.click(screen.getByText('Send to OpenAI'))
    expect(await screen.findByText(/The AI gave a category to 1 recording\./)).toBeTruthy()
    expect(sortDay.mock.calls.at(-1)![1]).toBe('OpenAI')
    expect(summarizeDay).not.toHaveBeenCalled()
  })

  it('says what went wrong, and is not offered when AI cleanup is off', async () => {
    mockApi({ recordings: { digests: vi.fn().mockResolvedValue({}), summarizeDay: vi.fn().mockResolvedValue({ status: 'error', message: 'OpenAI did not give a summary.' }) } })
    const { unmount } = render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Summarize day'))
    expect((await screen.findByRole('alert')).textContent).toContain('OpenAI did not give a summary.')
    unmount()
    mockApi({ settings: { load: vi.fn().mockResolvedValue({ cleanupEnabled: false }) } })
    render(createElement(RecordingsView))
    await screen.findByText('More')
    await waitFor(() => expect(screen.queryByText('Summarize day')).toBeNull())
  })
})

describe('RecordingsPanel — the menu of a day', () => {
  it('works from the keyboard, with deleting last', async () => {
    mockApi()
    render(createElement(RecordingsView))
    const more = await screen.findByRole('button', { name: /^More, .*Mar 2024$/ })
    expect([more.getAttribute('aria-haspopup'), more.getAttribute('aria-expanded')]).toEqual(['menu', 'false'])
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Sort with AI', 'Save this day', 'Delete this day'])
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(items[0], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[2])
    fireEvent.keyDown(items[2], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(items[0], { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more)
  })

  it('closes when the focus goes elsewhere', async () => {
    mockApi()
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('More'))
    act(() => screen.getByText('Notepad').focus())
    expect(screen.queryByRole('menu')).toBeNull()
  })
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

describe('RecordingsPanel — days and the keyboard', () => {
  it('names the last two days, also on the first of a month', () => {
    const now = new Date(2027, 2, 1, 0, 5)
    expect([dayName('2027-03-01', now), dayName('2027-02-28', now)]).toEqual(['Today', 'Yesterday'])
    expect(dayName('2026-03-01', now)).toMatch(/1 Mar 2026$/)
  })
  it('goes through the recordings with the arrows, over the headers of days', async () => {
    const day = 86_400_000
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([0, 1, 2].map((n) => ({ ...RECORDING, id: `rec-${n}`, timestamp: RECORDING.timestamp - n * day, transcription: `text ${n}` }))) } })
    render(createElement(RecordingsView))
    await screen.findByText('text 0')
    const press = (key: string): string => {
      fireEvent.keyDown(document.activeElement!, { key })
      return document.activeElement!.id
    }
    document.getElementById('recording-rec-0')!.focus()
    expect(['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'ArrowUp', 'End'].map(press)).toEqual(
      [1, 2, 2, 1, 0, 0, 2].map((n) => `recording-rec-${n}`))
    const box = screen.getByLabelText('Search transcripts')
    box.focus()
    press('ArrowDown')
    expect(document.activeElement).toBe(box)
  })
})

describe('RecordingsPanel — the notepad', () => {
  it('opens without any recording, saves what is typed, and deletes only after a second click', async () => {
    const savePage = vi.fn().mockResolvedValue('saved')
    mockApi({ recordings: { savePage, page: vi.fn().mockResolvedValue('before'), pageDays: vi.fn().mockResolvedValue([]), list: vi.fn().mockResolvedValue([]) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Notepad'))
    const box = await screen.findByLabelText('Your notes, Today') as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe('before'))
    fireEvent.change(box, { target: { value: 'before and after' } })
    expect(savePage).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d\d-\d\d$/), 'before and after', 'before')
    await screen.findByText('3 words, saved')
    fireEvent.click(screen.getByText('Delete page'))
    expect(savePage).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Confirm?'))
    await waitFor(() => expect(savePage.mock.calls.at(-1)!.slice(1)).toEqual(['', 'before and after']))
  })
  it('puts a recording of the day on the page, and does not open when the page cannot be read', async () => {
    const savePage = vi.fn().mockResolvedValue('saved')
    const page = vi.fn().mockResolvedValue('mine')
    mockApi({ recordings: { savePage, page, pageDays: vi.fn().mockResolvedValue([]), list: vi.fn().mockResolvedValue([{ ...RECORDING, timestamp: Date.now(), transcription: 'spoken' }]) } })
    const { unmount } = render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Notepad'))
    const add = await screen.findByText('Add to page') as HTMLButtonElement
    await waitFor(() => expect(add.disabled).toBe(false))
    fireEvent.click(add)
    expect(savePage.mock.calls[0][1]).toBe('mine\n\nspoken')
    unmount()
    page.mockRejectedValue(new Error('locked'))
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Notepad'))
    expect((await screen.findByRole('alert')).textContent).toContain('cannot be opened')
    expect(screen.queryByLabelText('Your notes, Today')).toBeNull()
  })
})

describe('RecordingsPanel — deleting recordings next to a written page', () => {
  const key = (): string => { const d = new Date(RECORDING.timestamp); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  it.each([['Delete this day', false], ['Delete this day', true], ['Delete All', false], ['Delete All', true]])('%s asks in words, and the page goes only when it is ticked (%s)', async (button, too) => {
    const deleteAll = vi.fn().mockResolvedValue(undefined)
    mockApi({ recordings: { deleteAll, deleteByDate: vi.fn().mockResolvedValue(undefined), pageDays: vi.fn().mockResolvedValue([key()]) } })
    const byDate = window.api.recordings.deleteByDate
    render(createElement(RecordingsView))
    await (button === 'Delete All' ? screen.findByText(button).then((b) => fireEvent.click(b)) : pickDay(button))
    const ask = await screen.findByRole('alertdialog')
    expect(screen.queryByText('Confirm?')).toBeNull()
    expect(document.activeElement).toBe(within(ask).getByText('Cancel'))
    const tick = within(ask).getByRole('checkbox') as HTMLInputElement
    expect(tick.checked).toBe(false)
    expect(ask.textContent).toContain('It keeps')
    if (too) fireEvent.click(tick)
    fireEvent.click(within(ask).getByText(too ? 'Delete both' : 'Delete recordings'))
    if (button === 'Delete All') expect(deleteAll).toHaveBeenCalledWith(too)
    else expect(byDate).toHaveBeenCalledWith(key(), too)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(document.activeElement!.id).toBe('recordings-list'))
  })
  it.each(['Delete this day', 'Delete All'])('%s: Cancel deletes nothing and gives the focus back', async (button) => {
    const deleteAll = vi.fn()
    mockApi({ recordings: { deleteAll, deleteByDate: vi.fn(), pageDays: vi.fn().mockResolvedValue([key()]) } })
    render(createElement(RecordingsView))
    await (button === 'Delete All' ? screen.findByText(button).then((b) => fireEvent.click(b)) : pickDay(button))
    fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(button === 'Delete All' ? button : 'More')))
    expect(deleteAll).not.toHaveBeenCalled()
    expect(window.api.recordings.deleteByDate).not.toHaveBeenCalled()
  })
  it('text that could not be saved is there again after another tab, and is gone when the page is deleted', async () => {
    const today = Date.now()
    const day = new Date(today)
    const name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    const savePage = vi.fn().mockRejectedValue(new Error('full'))
    mockApi({ recordings: { savePage, page: vi.fn().mockResolvedValue(''), pageDays: vi.fn().mockResolvedValue([name]), deleteByDate: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue([{ ...RECORDING, timestamp: today }]) } })
    const open = async (): Promise<HTMLTextAreaElement> => {
      fireEvent.click(await screen.findByText('Notepad'))
      const box = await screen.findByLabelText('Your notes, Today') as HTMLTextAreaElement
      await waitFor(() => expect(box.readOnly).toBe(false))
      return box
    }
    const first = render(createElement(RecordingsView))
    fireEvent.change(await open(), { target: { value: 'not on the disk' } })
    await screen.findByText(/Not saved yet/)
    first.unmount()
    render(createElement(RecordingsView))
    expect((await open()).value).toBe('not on the disk')
    expect(screen.getByText(/Not saved yet/)).toBeTruthy()
    await pickDay('Delete this day')
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByText('Delete both'))
    await waitFor(() => expect(screen.queryByText('Delete both')).toBeNull())
    await waitFor(() => {
      const box = screen.getByLabelText('Your notes, Today') as HTMLTextAreaElement
      expect([box.readOnly, box.value]).toEqual([false, '']) // not only empty because it is still loading
    })
    expect(screen.queryByText(/Not saved yet/)).toBeNull()
  })
})

describe('RecordingsPanel — what a deletion leaves behind', () => {
  it('says that an audio file is still there, and that the notepad could not be read', async () => {
    const deleteByDate = vi.fn().mockResolvedValue(undefined)
    mockApi({ recordings: { deleteByDate, audioStillThere: vi.fn().mockResolvedValue(1), pageDays: vi.fn().mockRejectedValue(new Error('no')) } })
    render(createElement(RecordingsView))
    await pickDay('Delete this day')
    fireEvent.click(await screen.findByText('Confirm?'))
    await screen.findByText(/using 1 audio file of what you deleted.*notepad cannot be read/)
    expect(deleteByDate).toHaveBeenCalled()
  })
})

describe('RecordingsPanel — a page that could not be saved', () => {
  it.each(['Delete this day', 'Delete All'])('%s with the notepad gives it up at once, before asking what stays', async (button) => {
    const d = new Date(RECORDING.timestamp)
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const saver = new PageSaver(vi.fn().mockRejectedValue(new Error('full')), '', () => {})
    keepPage(day, saver)
    saver.change('typed')
    let keptThen: unknown = 'not asked'
    mockApi({ recordings: {
      deleteAll: vi.fn().mockResolvedValue(undefined), deleteByDate: vi.fn().mockResolvedValue(undefined), pageDays: vi.fn().mockResolvedValue([day]),
      audioStillThere: vi.fn(async () => { keptThen = openPage(day); return 0 })
    } })
    render(createElement(RecordingsView))
    await (button === 'Delete All' ? screen.findByText(button).then((b) => fireEvent.click(b)) : pickDay(button))
    const ask = await screen.findByRole('alertdialog')
    fireEvent.click(within(ask).getByRole('checkbox'))
    fireEvent.click(within(ask).getByText('Delete both'))
    await waitFor(() => expect(keptThen).toBeUndefined())
  })
})

describe('RecordingsPanel — a week', () => {
  it('shows its numbers without asking anybody, and asks before the text leaves', async () => {
    const summarizeDay = vi.fn().mockResolvedValue({ status: 'confirm', recipient: 'OpenAI', count: 1 })
    mockApi({ recordings: { summarizeDay, list: vi.fn().mockResolvedValue([{ ...RECORDING, timestamp: Date.now() }]), digests: vi.fn().mockResolvedValue({}) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Week'))
    const box = screen.getByTestId('week-recap')
    expect(box.textContent).toContain('This week')
    expect(box.textContent).toMatch(/\d+ words in 1 recording/)
    expect((within(box).getByText('Next week') as HTMLButtonElement).disabled).toBe(true)
    expect(summarizeDay).not.toHaveBeenCalled()
    fireEvent.click(within(box).getByText('Summarize week'))
    expect((await within(box).findByRole('alertdialog')).textContent).toContain('The text of 1 recording from this week will be sent to OpenAI')
    expect(summarizeDay.mock.calls[0][0]).toMatch(/^week-\d{4}-\d\d-\d\d$/)
    fireEvent.click(within(box).getByText('Previous week'))
    expect(box.textContent).toContain('No text was dictated in this week.')
    expect(within(box).queryByText('Summarize week')).toBeNull()
  })
})

describe('RecordingsPanel — text without audio', () => {
  it('deletes the audio only after a second click', async () => {
    const deleteAudio = vi.fn().mockResolvedValue(true)
    mockApi({ recordings: { deleteAudio, getAudio: vi.fn().mockResolvedValue(new Uint8Array([1])) } })
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(await screen.findByText('Delete audio, keep text'))
    expect(deleteAudio).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Delete the audio for good?'))
    await waitFor(() => expect(deleteAudio).toHaveBeenCalledWith('rec-1'))
  })

  it('says that only the text was kept, and offers nothing that needs the audio', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, filename: '', size: 0 }]), getAudio: vi.fn().mockResolvedValue(null) } })
    render(createElement(RecordingsView))
    await screen.findByText(/we need to finish the report/)
    expect(screen.queryByLabelText('Transcribe again')).toBeNull()
    await openDetail()
    expect(screen.getByText(/Only the text was kept/)).toBeTruthy()
    expect(screen.queryByText('Delete audio, keep text')).toBeNull()
    expect(screen.getByText('Transcribe again').closest('button')!.disabled).toBe(true)
  })
})

describe('RecordingsPanel — categories', () => {
  const other = { ...RECORDING, id: 'rec-2', transcription: 'buy milk', category: 'mine' }

  it('filters the list, and hides what concerns the whole day meanwhile', async () => {
    mockApi({ recordings: {
      list: vi.fn().mockResolvedValue([{ ...RECORDING, category: 'work' }, other]),
      categories: vi.fn().mockResolvedValue([{ id: 'mine', label: 'Shopping' }])
    } })
    render(createElement(RecordingsView))
    const chips = within(await screen.findByRole('group', { name: 'Show a category' }))
    const shopping = await chips.findByText('Shopping 1')
    expect(chips.queryByText(/Ideas/)).toBeNull() // no recording has it
    fireEvent.click(shopping)
    expect(screen.queryByText(/we need to finish the report/)).toBeNull()
    expect(screen.getByText('buy milk')).toBeTruthy()
    expect(screen.queryByText('More')).toBeNull()
    fireEvent.click(chips.getByText('All'))
    expect(screen.getByText(/we need to finish the report/)).toBeTruthy()
    expect(screen.getByText('More')).toBeTruthy()
  })

  it('sets a category, makes a new one, and deletes an own one after a second click', async () => {
    const update = vi.fn().mockResolvedValue(null)
    const addCategory = vi.fn().mockResolvedValue('new-id')
    const removeCategory = vi.fn().mockResolvedValue(undefined)
    const list = vi.fn().mockResolvedValue([{ ...RECORDING }])
    mockApi({ recordings: { list, update, addCategory, removeCategory, categories: vi.fn().mockResolvedValue([{ id: 'mine', label: 'Shopping' }]) } })
    render(createElement(RecordingsView))
    expect(screen.queryByRole('group', { name: 'Show a category' })).toBeNull()
    await openDetail()
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'ideas' } })
    await waitFor(() => expect(update).toHaveBeenCalledWith('rec-1', { category: 'ideas' }))
    expect(screen.queryByText('Delete category')).toBeNull()

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '+new' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: ' Travel ' } })
    list.mockResolvedValue([{ ...RECORDING, category: 'mine' }])
    fireEvent.keyDown(screen.getByLabelText('Category'), { key: 'Enter' })
    await waitFor(() => expect(update).toHaveBeenLastCalledWith('rec-1', { category: 'new-id' }))
    expect(addCategory).toHaveBeenCalledWith('Travel')

    fireEvent.click(await screen.findByText('Delete category'))
    expect(removeCategory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Delete this category everywhere?'))
    await waitFor(() => expect(removeCategory).toHaveBeenCalledWith('mine'))
  })
})

describe('RecordingsPanel: correcting a text', () => {
  const box = (): HTMLTextAreaElement => screen.getByLabelText('Text of the recording') as HTMLTextAreaElement
  const start = async (): Promise<void> => {
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Edit text'))
  }

  it('saves the new text, keeps the original, and Undo brings the old one back', async () => {
    mockApi()
    await start()
    fireEvent.change(box(), { target: { value: 'We need to finish the report by Friday.' } })
    fireEvent.click(screen.getByText('Save'))
    expect(await screen.findByText('We need to finish the report by Friday.')).toBeTruthy()
    expect(window.api.recordings.editText).toHaveBeenCalledWith('rec-1', 'We need to finish the report by Friday.', RECORDING.transcription, undefined)
    fireEvent.click(screen.getByText('Show the original'))
    expect(screen.getByTestId('original-text').textContent).toBe(RECORDING.transcription)
    fireEvent.click(screen.getByText('Undo'))
    expect(await screen.findByText(RECORDING.transcription)).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('You changed this text.')).toBeNull())
  })

  it('Cancel changes nothing, and an empty text cannot be saved', async () => {
    mockApi()
    await start()
    fireEvent.change(box(), { target: { value: '  ' } })
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box(), { target: { value: 'other' } })
    fireEvent.click(screen.getByText('Cancel'))
    cleanup()
    expect(window.api.recordings.editText).not.toHaveBeenCalled()
  })

  it('going back to the list in the middle of it does not lose what was typed', async () => {
    mockApi()
    await start()
    fireEvent.change(box(), { target: { value: 'typed but not saved' } })
    fireEvent.click(screen.getByText('Recordings'))
    await waitFor(() => expect(window.api.recordings.editText).toHaveBeenCalledWith('rec-1', 'typed but not saved', RECORDING.transcription, undefined))
  })

  it('says so when it was not saved, and keeps what was typed', async () => {
    mockApi({ recordings: { editText: vi.fn().mockResolvedValue(null) } })
    await start()
    fireEvent.change(box(), { target: { value: 'mine' } })
    fireEvent.click(screen.getByText('Save'))
    expect((await screen.findByRole('alert')).textContent).toContain('Not saved')
    expect(box().value).toBe('mine')
  })

  it('a conversation is corrected turn by turn, and the buttons are there only when asked for', async () => {
    const talk = { ...RECORDING, provider: 'conversation', segments: [{ speaker: 'a', start: 0, end: 1, text: 'we need to finish the report' }, { speaker: 'b', start: 1, end: 2, text: 'helo' }] }
    const editText = vi.fn(async () => ({ ...talk, segments: [talk.segments[0], { ...talk.segments[1], text: 'hello', originalText: 'helo' }] }))
    mockApi({ recordings: { editText, list: vi.fn().mockResolvedValue([talk]) } })
    render(createElement(RecordingsView))
    await openDetail()
    expect(screen.queryByText('Edit text')).toBeNull()
    fireEvent.click(screen.getByText('Correct the text'))
    fireEvent.click(screen.getByLabelText('Edit text of Speaker 2'))
    fireEvent.change(screen.getByLabelText('Text of Speaker 2'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByText('Save'))
    expect(await screen.findByText('hello')).toBeTruthy()
    expect(editText).toHaveBeenCalledWith('rec-1', 'hello', 'helo', 1)
    fireEvent.click(screen.getByText('Done'))
    expect(screen.queryByText('Edit text')).toBeNull()
    expect(screen.getByText('You changed this text.')).toBeTruthy()
    fireEvent.click(screen.getByText('Transcribe again'))
    expect(await screen.findByText('Keep it')).toBeTruthy()
  })

  it('says why there is no audio when it was removed to make room', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, filename: '', size: 0, audioRemoved: 'space' }]), getAudio: vi.fn().mockResolvedValue(null) } })
    render(createElement(RecordingsView))
    expect(await screen.findByText('audio removed to save space')).toBeTruthy()
    await openDetail()
    expect(screen.getByText(/The audio was removed to save space/)).toBeTruthy()
  })

  it('asks also when the new text is typed but not saved yet', async () => {
    mockApi()
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Edit text'))
    fireEvent.change(screen.getByLabelText('Text of the recording'), { target: { value: 'half typed' } })
    fireEvent.click(screen.getByText('Transcribe again'))
    fireEvent.click(await screen.findByText('Keep it'))
    expect(window.api.recordings.reprocess).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Cancel'))
    fireEvent.click(screen.getByText('Transcribe again'))
    await waitFor(() => expect(window.api.recordings.reprocess).toHaveBeenCalledTimes(1))
  })

  it('asks before transcribing again replaces what the user wrote', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, originalText: 'as heard', editedAt: 5 }]) } })
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Transcribe again'))
    fireEvent.click(await screen.findByText('Keep it'))
    expect(window.api.recordings.reprocess).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Transcribe again'))
    fireEvent.click(await screen.findByText('Replace my version'))
    await waitFor(() => expect(window.api.recordings.reprocess).toHaveBeenCalledTimes(1))
  })
})

describe('RecordingsPanel — on-demand Clean up action', () => {
  it('renders a Clean up trigger for a completed recording with a transcript, opening a menu with mode/templates/custom', async () => {
    mockApi()
    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    expect(screen.getByTestId('cleanup-menu')).toBeTruthy()
    expect(screen.getByText('Clean up (full)')).toBeTruthy()
    expect(screen.getByText('Notes')).toBeTruthy()
    expect(screen.getByText('Custom instruction…')).toBeTruthy()
  })

  it('opens the menu inside the window when the button is near its right edge', async () => {
    mockApi()
    render(createElement(RecordingsView))
    await openDetail()
    const trigger = screen.getByText('Clean up')
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ left: window.innerWidth - 120 } as DOMRect)
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240)
    fireEvent.click(trigger)
    width.mockRestore()
    // 240 of the menu and 16 to the edge, in the 120 that are left.
    expect(screen.getByTestId('cleanup-menu').style.left).toBe('-136px')
  })

  it('emits the IPC call with the template id and renders the result with a Copy button', async () => {
    const { cleanup: cleanupMock } = mockApi()
    cleanupMock.mockResolvedValue({ text: '- Finish the report by Friday', ok: true, cleanedWith: 'Notes' })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Notes'))

    expect(cleanupMock).toHaveBeenCalledWith('rec-1', { templateId: 't1' })

    await waitFor(() => expect(screen.getByText('- Finish the report by Friday')).toBeTruthy())
    expect(screen.getByText('Cleaned (Notes)')).toBeTruthy()

    const resultBlock = screen.getByTestId('cleanup-result')
    fireEvent.click(within(resultBlock).getByText('Copy'))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('- Finish the report by Friday')
  })

  it('can be cancelled, and says when it took too long', async () => {
    const { cleanup: cleanupMock } = mockApi()
    let finish: (r: unknown) => void = () => {}
    cleanupMock.mockReturnValue(new Promise((r) => { finish = r }))
    const cancelCleanup = vi.fn(async () => finish({ text: '', ok: false, cleanedWith: 'full', stopped: 'cancelled' }))
    Object.assign(window.api.recordings, { cancelCleanup })
    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Clean up (full)'))
    fireEvent.click(await screen.findByLabelText('Cancel the cleanup'))
    expect(cancelCleanup).toHaveBeenCalledWith('rec-1')
    await waitFor(() => expect(screen.getByText('Clean up')).toBeTruthy())
    expect(screen.queryByText(/is unchanged/)).toBeNull()

    cleanupMock.mockResolvedValue({ text: '', ok: false, cleanedWith: 'full', stopped: 'timeout' })
    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Clean up (full)'))
    expect(await screen.findByText(/took too long/)).toBeTruthy()
  })

  it('sends the default mode option for the plain "Clean up (full)" menu item', async () => {
    const { cleanup: cleanupMock } = mockApi()
    cleanupMock.mockResolvedValue({ text: 'Cleaned.', ok: true, cleanedWith: 'full' })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Clean up (full)'))

    expect(cleanupMock).toHaveBeenCalledWith('rec-1', { mode: 'full' })
    await waitFor(() => expect(screen.getByText('Cleaned.')).toBeTruthy())
  })

  it('sends a custom instruction when typed into the "Custom instruction…" field and Apply is clicked', async () => {
    const { cleanup: cleanupMock } = mockApi()
    cleanupMock.mockResolvedValue({ text: 'Summarized.', ok: true, cleanedWith: 'Custom instruction' })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Custom instruction…'))

    const textarea = screen.getByPlaceholderText('e.g. Summarize in two sentences')
    fireEvent.change(textarea, { target: { value: 'Summarize in one sentence' } })
    fireEvent.click(screen.getByText('Apply'))

    expect(cleanupMock).toHaveBeenCalledWith('rec-1', { customInstruction: 'Summarize in one sentence' })
    await waitFor(() => expect(screen.getByText('Summarized.')).toBeTruthy())
  })

  it('fails soft with an inline hint (no cleaned text, no error dialog) when the result is ok: false', async () => {
    const { cleanup: cleanupMock } = mockApi()
    cleanupMock.mockResolvedValue({ text: 'um so like we need to finish the report by friday', ok: false, cleanedWith: 'full' })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Clean up (full)'))

    await waitFor(() => expect(screen.getByTestId('cleanup-hint')).toBeTruthy())
    expect(screen.getByTestId('cleanup-hint').textContent).toMatch(/no usable answer. Your text is unchanged/)
  })

  it('fails soft with the same inline hint when the IPC call itself rejects (e.g. no handler registered)', async () => {
    const { cleanup: cleanupMock } = mockApi()
    cleanupMock.mockRejectedValue(new Error('No handler registered for recordings:cleanup'))

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Clean up (full)'))

    await waitFor(() => expect(screen.getByTestId('cleanup-hint')).toBeTruthy())
    expect(screen.getByTestId('cleanup-hint').textContent).toMatch(/no usable answer. Your text is unchanged/)
  })

  it('groups recordings by local day with a header per day, then deletes a day after a second confirm click', async () => {
    // Local-time Date constructor (not a UTC ISO string) so the group key
    // this test asserts on matches dayKeyOf's local getFullYear/Month/Date
    // regardless of the machine's timezone.
    const recA = {
      ...RECORDING,
      id: 'rec-a',
      timestamp: new Date(2024, 2, 10, 9, 0, 0).getTime(),
      transcription: 'first day recording transcript'
    }
    const recB = {
      ...RECORDING,
      id: 'rec-b',
      timestamp: new Date(2024, 2, 11, 9, 0, 0).getTime(),
      transcription: 'second day recording transcript'
    }
    const listMock = vi.fn()
      .mockResolvedValueOnce([recA, recB])
      .mockResolvedValueOnce([recB])
    const { deleteByDate } = mockApi({
      recordings: {
        list: listMock
      }
    })

    render(createElement(RecordingsView))

    await waitFor(() => expect(screen.getByText(/first day recording transcript/)).toBeTruthy())
    expect(screen.getByText(/second day recording transcript/)).toBeTruthy()

    const dayHeaderA = screen.getByTestId('day-header-2024-03-10')
    const dayHeaderB = screen.getByTestId('day-header-2024-03-11')
    expect(within(dayHeaderA).getByRole('heading', { name: dayName('2024-03-10') })).toBeTruthy()
    expect(within(dayHeaderA).getByText('1 recording')).toBeTruthy()
    expect(within(dayHeaderB).getByRole('heading', { name: dayName('2024-03-11') })).toBeTruthy()
    expect(within(dayHeaderB).getByText('1 recording')).toBeTruthy()

    fireEvent.click(within(dayHeaderA).getByText('More'))
    const deleteDayButton = within(dayHeaderA).getByText('Delete this day')
    fireEvent.click(deleteDayButton)
    expect(within(dayHeaderA).getByText('Confirm?')).toBeTruthy()
    expect(deleteByDate).not.toHaveBeenCalled()

    fireEvent.click(within(dayHeaderA).getByText('Confirm?'))
    expect(deleteByDate).toHaveBeenCalledWith('2024-03-10', false)

    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText(/first day recording transcript/)).toBeNull())
    expect(screen.getByText(/second day recording transcript/)).toBeTruthy()
    expect(screen.queryByTestId('day-header-2024-03-10')).toBeNull()
  })

  it('shows an inline error and does not close the detail view when deleting a recording rejects', async () => {
    mockApi({
      recordings: {
        delete: vi.fn().mockRejectedValue(new Error('unlink failed'))
      }
    })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Delete'))
    expect(window.api.recordings.delete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Delete for good?'))

    await waitFor(() => expect(screen.getByTestId('recordings-action-error')).toBeTruthy())
    expect(screen.getByTestId('recordings-action-error').textContent).toMatch(/Failed to delete recording/)
    // Detail view stays open (selection wasn't cleared) since the delete failed.
    expect(screen.getByText('Clean up')).toBeTruthy()
  })

  it('asks before deleting from the list, and forgets the question after a while', async () => {
    mockApi()
    render(createElement(RecordingsView))
    await screen.findByText(/we need to finish the report/)
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByLabelText('Delete'))
      expect(screen.getByText('Delete?')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(3100) })
      expect(screen.queryByText('Delete?')).toBeNull()
      expect(window.api.recordings.delete).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
    fireEvent.click(screen.getByLabelText('Delete'))
    fireEvent.click(screen.getByText('Delete?'))
    await waitFor(() => expect(window.api.recordings.delete).toHaveBeenCalledWith('rec-1'))
  })

  describe('Re-transcribe and local models, which read only WAV', () => {
    const decode = vi.fn()
    beforeEach(() => {
      decode.mockReset()
      decode.mockResolvedValue({ getChannelData: () => new Float32Array([0, 1, -1]) })
      vi.stubGlobal('AudioContext', class { decodeAudioData = decode; close = async (): Promise<void> => {} })
    })
    afterEach(() => { vi.unstubAllGlobals() })

    async function retranscribe(settings: Record<string, unknown>): Promise<unknown[][]> {
      const reprocess = vi.fn().mockResolvedValue(null)
      mockApi({
        recordings: { reprocess, getAudio: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])) },
        settings: { load: vi.fn().mockResolvedValue({ cleanupMode: 'full', cleanupTemplates: [], ...settings }) }
      })
      render(createElement(RecordingsView))
      await openDetail()
      fireEvent.click(screen.getByText('Transcribe again'))
      await waitFor(() => expect(reprocess).toHaveBeenCalledTimes(1))
      return reprocess.mock.calls
    }

    it('sends the recording along as 16 kHz mono WAV', async () => {
      const [[id, wav]] = await retranscribe({ providerChain: ['openai', 'selfhosted'] })
      expect(id).toBe('rec-1')
      const view = new DataView(wav as ArrayBuffer)
      const text = (at: number): string => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)))
      expect([text(0), text(8), text(36)]).toEqual(['RIFF', 'WAVE', 'data'])
      expect([view.getUint16(22, true), view.getUint32(24, true)]).toEqual([1, 16000])
      expect([0, 2, 4].map((i) => view.getInt16(44 + i, true))).toEqual([0, 32767, -32768])
    })

    it('converts nothing for a chain of cloud providers', async () => {
      expect(await retranscribe({ providerChain: ['openai'] })).toEqual([['rec-1', null]])
      expect(decode).not.toHaveBeenCalled()
    })

    it('still tries the other providers when the recording cannot be converted', async () => {
      decode.mockRejectedValue(new Error('damaged'))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await retranscribe({ providerChain: ['selfhosted', 'openai'] })).toEqual([['rec-1', null]])
    })
  })

  it('shows that it is transcribing again, and a second click sends nothing', async () => {
    let done!: (v: null) => void
    const reprocess = vi.fn(() => new Promise((r) => { done = r }))
    mockApi({ recordings: { reprocess } })
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Transcribe again'))
    fireEvent.click(await screen.findByText('Transcribing…'))
    await waitFor(() => expect(reprocess).toHaveBeenCalledTimes(1))
    await act(async () => done(null))
    expect(await screen.findByText('Transcribe again')).toBeTruthy()
    expect(reprocess).toHaveBeenCalledTimes(1)
  })

  it('the list leaves cutting the text to the width of the window', async () => {
    const long = 'word '.repeat(60).trim()
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, transcription: long }]) } })
    render(createElement(RecordingsView))
    const text = await screen.findByText(long)
    expect(text.style.overflow).toBe('hidden')
  })

  it.each(['completed', 'failed'])('a %s recording without its audio file cannot be transcribed again, and says why', async (status) => {
    const reprocess = vi.fn()
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, status, error: status === 'failed' ? 'we need to finish the report' : undefined }]), getAudio: vi.fn().mockResolvedValue(null), reprocess } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText(/we need to finish the report/))
    expect(await screen.findByText(/audio file is not on this computer/)).toBeTruthy()
    const button = screen.getByText('Transcribe again').closest('button')!
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(reprocess).not.toHaveBeenCalled()
  })

  it('Escape closes the details wherever the focus is, but not while text is typed or a menu is open', async () => {
    mockApi()
    render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByTestId('cleanup-menu')).toBeNull()
    expect(screen.getByText('Recording detail')).toBeTruthy()
    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Custom instruction…'))
    fireEvent.keyDown(screen.getByLabelText('Custom instruction'), { key: 'Escape' })
    expect(screen.getByText('Recording detail')).toBeTruthy()
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByText('Recording detail')).toBeNull()
  })

  it('says why a transcription failed also when the tab was changed meanwhile, once', async () => {
    let fail!: (e: Error) => void
    mockApi({ recordings: { reprocess: vi.fn(() => new Promise((_r, no) => { fail = no })) } })
    const first = render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Transcribe again'))
    await waitFor(() => expect(fail).toBeTruthy())
    first.unmount()
    await act(async () => fail(new Error('No speech was recognised')))
    const second = render(createElement(RecordingsView))
    expect((await screen.findByRole('alert')).textContent).toContain('No speech was recognised')
    second.unmount()
    render(createElement(RecordingsView))
    await screen.findByText(/we need to finish the report/)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a row shows the time only, because the day is in the heading, and up to two lines of text', async () => {
    mockApi()
    render(createElement(RecordingsView))
    const text = await screen.findByText(/we need to finish the report/)
    expect(text.style.webkitLineClamp || text.style.getPropertyValue('-webkit-line-clamp')).toBe('2')
    expect(text.closest('button')!.textContent).toMatch(/^\d\d:\d\d(?!:)/)
    expect(text.closest('button')!.textContent).not.toContain('2024-')
  })

  it('does not explain rows that are not there', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([]) } })
    render(createElement(RecordingsView))
    await screen.findByText('No recordings yet')
    expect(screen.queryByText(/any row/)).toBeNull()
  })

  it('still knows what it is transcribing after the tab was changed and opened again', async () => {
    let done!: (v: null) => void
    const reprocess = vi.fn(() => new Promise((r) => { done = r }))
    mockApi({ recordings: { reprocess } })
    const first = render(createElement(RecordingsView))
    await openDetail()
    fireEvent.click(screen.getByText('Transcribe again'))
    await waitFor(() => expect(reprocess).toHaveBeenCalledTimes(1))
    first.unmount()
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Transcribing again…'))
    fireEvent.click(await screen.findByText('Transcribing…'))
    expect(reprocess).toHaveBeenCalledTimes(1)
    await act(async () => done(null))
    expect(await screen.findByText('Transcribe again')).toBeTruthy()
  })

  it('a failed row shows the whole message, also the part that says what to do', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, status: 'failed', transcription: undefined, error: 'OpenAI API error 401' }]) } })
    render(createElement(RecordingsView))
    expect((await screen.findByText(/Check it in Settings, Providers/)).style.display).toBe('block')
  })

  it('shows no made-up sound wave, and says when there is no audio', async () => {
    mockApi({ recordings: { getAudio: vi.fn().mockResolvedValue(null) } })
    render(createElement(RecordingsView))
    await openDetail()
    expect(await screen.findByText(/audio file is not on this computer/)).toBeTruthy()
    expect(screen.queryByLabelText('Play')).toBeNull()
  })

  it('focus goes to the next recording after a delete, and to the list when it was the last', async () => {
    const all = ['a', 'b'].map((id, i) => ({ ...RECORDING, id, timestamp: RECORDING.timestamp - i, transcription: `text ${id}` }))
    let left = all
    mockApi({ recordings: { list: vi.fn(async () => left), delete: vi.fn(async (id: string) => { left = left.filter((r) => r.id !== id); return true }) } })
    render(createElement(RecordingsView))
    await screen.findByText('text a')
    for (const expected of ['recording-b', 'recordings-list']) {
      fireEvent.click(screen.getAllByLabelText('Delete')[0])
      fireEvent.click(screen.getByLabelText(/Press again to confirm/))
      await waitFor(() => expect(document.activeElement?.id).toBe(expected))
    }
  })

  it('"Clean up" is a menu that the arrow keys walk through', async () => {
    mockApi({ settings: { load: vi.fn().mockResolvedValue({ cleanupEnabled: true, cleanupMode: 'full', cleanupTemplates: TEMPLATES }) } })
    render(createElement(RecordingsView))
    await openDetail()
    await waitFor(() => expect((screen.getByText('Clean up').closest('button') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByText('Clean up'))
    const items = screen.getAllByRole('menuitem')
    expect(screen.getByRole('menu').contains(items[0])).toBe(true)
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(items[1], { key: 'End' })
    expect(document.activeElement).toBe(items.at(-1))
    fireEvent.keyDown(items.at(-1)!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
  })

  it('a failure that the settings can fix has a way there', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, status: 'failed', transcription: undefined, error: 'OpenAI API error 401' }]) } })
    const openTab = vi.fn()
    Object.assign(window.api.settings, { openTab })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText(/did not accept the API key/))
    fireEvent.click(await screen.findByText('Open Providers'))
    expect(openTab).toHaveBeenCalledWith('providers')
  })

  it('shows an inline error when reprocessing a recording rejects, without an unhandled rejection', async () => {
    mockApi({
      recordings: {
        reprocess: vi.fn().mockRejectedValue(new Error('reprocess failed'))
      }
    })

    render(createElement(RecordingsView))
    await openDetail()

    fireEvent.click(screen.getByText('Transcribe again'))

    await waitFor(() => expect(screen.getByTestId('recordings-action-error')).toBeTruthy())
    expect(screen.getByTestId('recordings-action-error').textContent).toMatch(/Failed to reprocess recording, nothing was changed. reprocess failed/)
  })

  it('shows an inline error and resets the confirm state when "Delete All" rejects', async () => {
    mockApi({
      recordings: {
        deleteAll: vi.fn().mockRejectedValue(new Error('delete all failed'))
      }
    })

    render(createElement(RecordingsView))
    await waitFor(() => expect(screen.getByText(/we need to finish the report/)).toBeTruthy())

    fireEvent.click(screen.getByText('Delete All'))
    expect(screen.getByText('Confirm?')).toBeTruthy()
    fireEvent.click(screen.getByText('Confirm?'))

    await waitFor(() => expect(screen.getByTestId('recordings-action-error')).toBeTruthy())
    expect(screen.getByTestId('recordings-action-error').textContent).toMatch(/Failed to delete all recordings/)
    // Confirm state resets back to "Delete All" rather than staying stuck on "Confirm?".
    expect(screen.getByText('Delete All')).toBeTruthy()
  })

  it('shows an inline error and resets the day confirm state when "Delete this day" rejects', async () => {
    const recA = {
      ...RECORDING,
      id: 'rec-a',
      timestamp: new Date(2024, 2, 10, 9, 0, 0).getTime(),
      transcription: 'first day recording transcript'
    }
    mockApi({
      recordings: {
        list: vi.fn().mockResolvedValue([recA]),
        deleteByDate: vi.fn().mockRejectedValue(new Error('day delete failed'))
      }
    })

    render(createElement(RecordingsView))
    await waitFor(() => expect(screen.getByText(/first day recording transcript/)).toBeTruthy())

    const dayHeaderA = screen.getByTestId('day-header-2024-03-10')
    fireEvent.click(within(dayHeaderA).getByText('More'))
    fireEvent.click(within(dayHeaderA).getByText('Delete this day'))
    expect(within(dayHeaderA).getByText('Confirm?')).toBeTruthy()
    fireEvent.click(within(dayHeaderA).getByText('Confirm?'))

    await waitFor(() => expect(screen.getByTestId('recordings-action-error')).toBeTruthy())
    expect(screen.getByTestId('recordings-action-error').textContent).toMatch(/Failed to delete recordings for that day/)
    // Confirm state resets back to "Delete this day" rather than staying stuck on "Confirm?".
    expect(screen.queryByText('Confirm?')).toBeNull()
    fireEvent.click(within(dayHeaderA).getByText('More'))
    expect(within(dayHeaderA).getByText('Delete this day')).toBeTruthy()
  })

  it('hydrates a persisted cleanedText/cleanedWith from the recording entry without an extra IPC call', async () => {
    const { cleanup: cleanupMock } = mockApi({
      recordings: {
        list: vi.fn().mockResolvedValue([
          { ...RECORDING, cleanedText: 'Previously cleaned text', cleanedWith: 'light' }
        ])
      }
    })

    render(createElement(RecordingsView))
    await openDetail()

    expect(screen.getByText('Previously cleaned text')).toBeTruthy()
    expect(screen.getByText('Cleaned (light)')).toBeTruthy()
    expect(cleanupMock).not.toHaveBeenCalled()
  })
})

describe('RecordingsView history unreadable notice', () => {
  it('shows the notice with Retry when recordings:list rejects with INDEX_UNAVAILABLE, and recovers on retry', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("Error invoking remote method 'recordings:list': Error: [INDEX_UNAVAILABLE] locked"))
      .mockResolvedValue([{ ...RECORDING }])
    mockApi({ recordings: { list } })
    render(createElement(RecordingsView))
    await waitFor(() => expect(screen.getByTestId('recordings-history-unreadable')).toBeTruthy())
    expect(screen.queryByText('No recordings yet')).toBeNull()
    fireEvent.click(screen.getByText('Retry'))
    await waitFor(() => expect(screen.queryByTestId('recordings-history-unreadable')).toBeNull())
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('RecordingsPanel — a failed recording', () => {
  it('explains the error in words, in the list and in the detail; Escape goes back to the row', async () => {
    mockApi({ recordings: { list: vi.fn().mockResolvedValue([{ ...RECORDING, status: 'failed', transcription: undefined, error: "Error invoking remote method 'dictation:transcribe': Error: OpenAI API error 500" }]) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText(/OpenAI has a problem right now/))
    const back = await screen.findByText('Recordings')
    expect(screen.getByText('What happened')).toBeTruthy()
    expect(document.body.textContent).not.toContain('remote method')
    await waitFor(() => expect(document.activeElement).toBe(back.closest('button')))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement?.id).toBe('recording-rec-1'))
  })
})

describe('RecordingsPanel — conversation recording', () => {
  type State = { active: boolean; startedAt: number | null }
  const withState = (): ((st: State) => void) => {
    let push: (st: State) => void = () => {}
    mockApi({ conversation: { onState: (cb: (st: State) => void) => { push = cb; return () => {} } } })
    return (st) => act(() => push(st))
  }

  it('asks the main process to record and never opens the microphone itself', async () => {
    withState()
    const getUserMedia = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('New Conversation'))
    await waitFor(() => expect(window.api.conversation.start).toHaveBeenCalledTimes(1))
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('shows the running recording with Stop, also when the window is opened in the middle of it', async () => {
    mockApi({
      recordings: { list: vi.fn().mockResolvedValue([]) },
      conversation: { state: vi.fn().mockResolvedValue({ active: true, startedAt: Date.now() - 65_000 }) }
    })
    render(createElement(RecordingsView))
    expect(await screen.findByText('Recording a conversation')).toBeTruthy()
    expect(screen.queryByText('No recordings yet')).toBeNull()
    fireEvent.click(await screen.findByText(/^Stop · 1:05/))
    expect(window.api.dictation.requestStop).toHaveBeenCalledTimes(1)
  })

  it('a pause stops the clock, and the button offers to go on', async () => {
    const pause = vi.fn()
    const now = Date.now()
    mockApi({
      recordings: { list: vi.fn().mockResolvedValue([]) },
      conversation: { pause, state: vi.fn().mockResolvedValue({ active: true, startedAt: now - 65_000, pausedAt: now - 5_000 }) }
    })
    render(createElement(RecordingsView))
    expect(await screen.findByText('Paused, nothing is recorded')).toBeTruthy()
    expect(await screen.findByText(/^Stop · 1:00/)).toBeTruthy()
    fireEvent.click(screen.getByText('Resume'))
    expect(pause).toHaveBeenCalledWith(false)
  })

  it('goes back to New Conversation when the recording ends elsewhere', async () => {
    const push = withState()
    render(createElement(RecordingsView))
    await screen.findByText('New Conversation')
    push({ active: true, startedAt: Date.now() })
    await screen.findByText(/^Stop · 0:00/)
    push({ active: false, startedAt: null })
    await screen.findByText('New Conversation')
  })

  it('says so when something else is being recorded', async () => {
    mockApi({ conversation: { start: vi.fn().mockResolvedValue(false) } })
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('New Conversation'))
    expect((await screen.findByRole('alert')).textContent).toContain('Stop it first')
  })

  it('reloads the list when the history changes elsewhere', async () => {
    let changed: () => void = () => {}
    mockApi({ recordings: { onChanged: (cb: () => void) => { changed = cb; return () => {} } } })
    render(createElement(RecordingsView))
    await screen.findByText('New Conversation')
    const before = vi.mocked(window.api.recordings.list).mock.calls.length
    act(() => changed())
    await waitFor(() => expect(window.api.recordings.list).toHaveBeenCalledTimes(before + 1))
  })
})
