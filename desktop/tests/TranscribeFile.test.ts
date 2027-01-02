// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const soundSeconds = vi.hoisted(() => vi.fn(async () => 61.5))
vi.mock('../src/renderer/audio/soundSeconds', () => ({ soundSeconds }))
import { RecordingsView } from '../src/renderer/components/recordings/RecordingsPanel'
import { whereFilesGo } from '../src/renderer/components/recordings/TranscribeFile'
import { MAX_SOUND_FILE } from '../src/shared/soundFile'

const addFile = vi.fn()
const reprocess = vi.fn()
const transcribeUnsaved = vi.fn()
let saveRecordings = true
const cancelReprocess = vi.fn(async () => {})
const getAudio = vi.fn()
const update = vi.fn(async (_id: string, _what: object): Promise<object | null> => null)
const get = vi.fn()
const OPENAI = { on: true, goesTo: 'OpenAI' as string | null }
let engines = [OPENAI]
let providerChain = ['openai']
const mp3 = (name = 'Wiadomość głosowa – Łódź.mp3'): File => new File([new Uint8Array([0x49, 0x44, 0x33, 4, 0])], name)
const onWindows = (yes: boolean): void => { Object.defineProperty(navigator, 'platform', { value: yes ? 'Win32' : 'MacIntel', configurable: true }) }

beforeEach(() => {
  vi.clearAllMocks()
  onWindows(true)
  engines = [OPENAI]
  providerChain = ['openai']
  saveRecordings = true
  addFile.mockResolvedValue({ id: 'rec-file' })
  reprocess.mockResolvedValue({ id: 'rec-file', status: 'completed' })
  // @ts-expect-error only what this view asks for
  window.api = {
    recordings: { list: vi.fn(async () => []), addFile, transcribeUnsaved, getAudio, get, update, engines: async () => engines, reprocess, cancelReprocess, onChanged: () => () => {} },
    settings: { load: vi.fn(async () => ({ providerChain, saveRecordings })) },
    conversation: { available: async () => true, state: async () => ({ active: false, startedAt: null }), onState: () => () => {} }
  }
})
afterEach(cleanup)

async function choose(...files: File[]): Promise<void> {
  render(createElement(RecordingsView))
  fireEvent.change(await screen.findByLabelText('Sound file'), { target: { files } })
}
const said = async (): Promise<string | null> => (await screen.findByTestId('recordings-action-error')).textContent

it('a chosen file is added and transcribed', async () => {
  await choose(mp3())
  await waitFor(() => expect(reprocess).toHaveBeenCalledWith('rec-file', null))
  const [bytes, seconds] = addFile.mock.calls[0]
  expect([...new Uint8Array(bytes)]).toEqual([0x49, 0x44, 0x33, 4, 0])
  expect(seconds).toBe(61.5)
  expect(addFile.mock.calls[0]).toHaveLength(2) // neither its name nor its place leaves the window
  await waitFor(() => expect(screen.queryByText(/^Transcribing Wiadomość/)).toBeNull())
  expect(screen.queryByTestId('recordings-action-error')).toBeNull()
})

it('a dropped file too, and the window does not open it', async () => {
  render(createElement(RecordingsView))
  const target = await screen.findByText('Transcribe a file')
  const dataTransfer = { types: ['Files'], files: [mp3()] }
  fireEvent.dragEnter(target, { dataTransfer })
  expect(screen.getByText('Drop the file to transcribe it')).toBeTruthy()
  const drop = createEvent.drop(target, { dataTransfer })
  fireEvent(target, drop)
  expect(drop.defaultPrevented).toBe(true)
  expect(screen.queryByText('Drop the file to transcribe it')).toBeNull()
  await waitFor(() => expect(reprocess).toHaveBeenCalledTimes(1))
})

it('text that is dragged is none of its business', async () => {
  render(createElement(RecordingsView))
  const target = await screen.findByText('Transcribe a file')
  const drop = createEvent.drop(target, { dataTransfer: { types: ['text/plain'], files: [] } })
  fireEvent(target, drop)
  expect(drop.defaultPrevented).toBe(false)
})

describe('what does not work is said, and nothing is sent', () => {
  const gone = Object.assign(mp3(), { arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotFoundError')) })
  const large = Object.defineProperty(mp3(), 'size', { value: MAX_SOUND_FILE + 1 })
  it.each<[string, File[], RegExp]>([
    ['another kind', [new File(['x'], 'umowa.pdf')], /can transcribe mp3, m4a, wav and ogg/],
    ['another kind with the right name', [new File(['%PDF-1.7'], 'umowa.mp3')], /although its name says so/],
    ['too large', [large], /larger than 25 MB/],
    ['empty', [new File([], 'a.mp3')], /is empty/],
    ['deleted in the meantime', [gone], /moved, deleted/],
    ['two at once', [mp3('a.mp3'), mp3('b.mp3')], /One file at a time/]
  ])('%s', async (_name, files, words) => {
    await choose(...files)
    expect(await said()).toMatch(words)
    expect(addFile).not.toHaveBeenCalled()
    expect(reprocess).not.toHaveBeenCalled()
  })
})

it('a history that takes nothing is no silence', async () => {
  addFile.mockRejectedValue(new Error("Error invoking remote method 'recordings:addFile': Error: disk full"))
  await choose(mp3())
  expect(await said()).toMatch(/^The file was not added to the history/)
  expect(reprocess).not.toHaveBeenCalled()
})

it('Cancel ends this transcription, and a second file waits for it', async () => {
  let end = (): void => {}
  reprocess.mockReturnValue(new Promise<null>((ok) => { end = () => ok(null) }))
  await choose(mp3())
  fireEvent.click(await screen.findByText('Cancel'))
  expect(cancelReprocess).toHaveBeenCalledWith('rec-file')
  const button = screen.getByText('Transcribe a file')
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(button) // the keyboard does not start again from the top
  expect(screen.getByText(/^Cancelling Wiadomość/)).toBeTruthy()
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [mp3('b.mp3')] } })
  expect(await said()).toMatch(/Wait until it is done/)
  expect(addFile).toHaveBeenCalledTimes(1)
  end()
  await waitFor(() => expect(screen.queryByText('Cancel')).toBeNull())
})

it('is not there on another system', async () => {
  onWindows(false)
  render(createElement(RecordingsView))
  await screen.findByText('Notepad')
  expect(screen.queryByText('Transcribe a file')).toBeNull()
})

it('Cancel while the sound is prepared for a local model: nobody gets it', async () => {
  providerChain = ['selfhosted']
  get.mockResolvedValue({ id: 'rec-file', fromFile: true, duration: 3600 })
  let read = (_: null): void => {}
  getAudio.mockReturnValue(new Promise<null>((ok) => { read = ok }))
  update.mockResolvedValue({ id: 'rec-file', status: 'failed', error: 'This transcription was cancelled.' })
  await choose(mp3())
  await waitFor(() => expect(getAudio).toHaveBeenCalled())
  fireEvent.click(await screen.findByText('Cancel'))
  read(null)
  await waitFor(() => expect(update).toHaveBeenCalledWith('rec-file', { status: 'failed', error: 'This transcription was cancelled.' }))
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Cancelled\. The file is in the list/))
  expect(reprocess).not.toHaveBeenCalled()
  expect(screen.queryByTestId('recordings-action-error')).toBeNull()
})

it('a failure is said at once, with what to do, and success to a screen reader', async () => {
  reprocess.mockResolvedValueOnce({ id: 'rec-file', status: 'failed', error: 'OpenAI API error 401' })
  await choose(mp3())
  expect(await said()).toBe('Wiadomość głosowa – Łódź.mp3: OpenAI did not accept the API key. Check it in Settings, Providers. A copy of the file is in the list, where you can transcribe it again.')
  reprocess.mockResolvedValueOnce({ id: 'rec-file', status: 'completed', transcription: 'Dzień dobry' })
  fireEvent.change(screen.getByLabelText('Sound file'), { target: { files: [mp3()] } })
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('The file was transcribed. The text is in the list.'))
  expect(screen.queryByTestId('recordings-action-error')).toBeNull()
})

it('another tab in between: the file is still at work, and can still be cancelled', async () => {
  let end = (): void => {}
  reprocess.mockReturnValue(new Promise<null>((ok) => { end = () => ok(null) }))
  await choose(mp3())
  await screen.findByText('Cancel')
  cleanup()
  render(createElement(RecordingsView))
  fireEvent.click(await screen.findByText('Cancel'))
  expect(cancelReprocess).toHaveBeenCalledWith('rec-file')
  end()
  await waitFor(() => expect(screen.queryByText(/^Cancelling/)).toBeNull())
})

it('the window says who gets the file', async () => {
  render(createElement(RecordingsView))
  expect(await screen.findByText('A sound file goes to OpenAI.')).toBeTruthy()
  const here = { on: true, goesTo: null }
  const groq = { on: true, goesTo: 'Groq' }
  expect(whereFilesGo([here])).toBe('A sound file stays on this computer.')
  expect(whereFilesGo([here, groq, { on: false, goesTo: 'Mistral' }])).toBe('A sound file stays on this computer. If that fails: Groq.')
  expect(whereFilesGo([groq, here])).toBe('A sound file goes to Groq. If that fails: this computer.')
  expect(whereFilesGo([{ on: false, goesTo: 'Mistral' }])).toMatch(/turn on a provider/)
})

it.each([3601, 0])('a sound of %s seconds is not unpacked for a local model: it could take all the memory', async (duration) => {
  providerChain = ['selfhosted']
  get.mockResolvedValue({ id: 'rec-file', fromFile: true, duration })
  await choose(mp3())
  await waitFor(() => expect(reprocess).toHaveBeenCalledWith('rec-file', null))
  expect(getAudio).not.toHaveBeenCalled()
})

it('when it cannot even be asked for, the entry does not say "Processing..." forever', async () => {
  reprocess.mockRejectedValue(new Error('no answer'))
  await choose(mp3())
  await waitFor(() => expect(update).toHaveBeenCalledWith('rec-file', expect.objectContaining({ status: 'failed' })))
  expect(await said()).toMatch(/^Failed to reprocess recording/)
})

describe('who saves no recordings', () => {
  beforeEach(() => { saveRecordings = false })

  it('gets the text on the screen until it is closed, also after another tab', async () => {
    transcribeUnsaved.mockResolvedValue({ text: 'Dzień dobry.', inHistory: false })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true })
    await choose(mp3())
    expect(await screen.findByText('Dzień dobry.')).toBeTruthy()
    expect(transcribeUnsaved).toHaveBeenCalledWith(expect.any(ArrayBuffer), 61.5, null)
    expect(addFile).not.toHaveBeenCalled()
    expect(reprocess).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('The file was transcribed. The text is above the list.')
    cleanup()
    render(createElement(RecordingsView))
    fireEvent.click(await screen.findByText('Copy'))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Dzień dobry.')
    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByText('Dzień dobry.')).toBeNull()
  })

  it('keeps the text, the only copy, when the next file is refused or fails', async () => {
    transcribeUnsaved.mockResolvedValueOnce({ text: 'Dzień dobry.', inHistory: false })
    await choose(mp3())
    await screen.findByText('Dzień dobry.')
    fireEvent.change(screen.getByLabelText('Sound file'), { target: { files: [new File(['x'], 'umowa.pdf')] } })
    expect(await said()).toMatch(/can transcribe mp3/)
    expect(screen.getByText('Dzień dobry.')).toBeTruthy()
    transcribeUnsaved.mockRejectedValueOnce(new Error('OpenAI API error 401'))
    fireEvent.change(screen.getByLabelText('Sound file'), { target: { files: [mp3()] } })
    await waitFor(() => expect(screen.getByTestId('recordings-action-error').textContent).toMatch(/did not accept/))
    expect(screen.getByText('Dzień dobry.')).toBeTruthy()
    transcribeUnsaved.mockResolvedValueOnce({ text: 'Do widzenia.', inHistory: false })
    fireEvent.change(screen.getByLabelText('Sound file'), { target: { files: [mp3()] } })
    await screen.findByText('Do widzenia.')
    expect(screen.queryByText('Dzień dobry.')).toBeNull()
    fireEvent.click(screen.getByText('Close'))
  })

  it('finds it in the list when the text is kept', async () => {
    transcribeUnsaved.mockResolvedValue({ text: 'Dzień dobry.', inHistory: true })
    await choose(mp3())
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('The file was transcribed. The text is in the list.'))
    expect(screen.queryByText('Copy')).toBeNull()
  })

  it('hears about a failure, without a word about a copy', async () => {
    transcribeUnsaved.mockRejectedValue(new Error('OpenAI API error 401'))
    await choose(mp3('a.mp3'))
    expect(await said()).toBe('a.mp3: OpenAI did not accept the API key. Check it in Settings, Providers.')
  })

  it('can cancel', async () => {
    let fail = (_: Error): void => {}
    transcribeUnsaved.mockReturnValue(new Promise((_ok, no) => { fail = no }))
    await choose(mp3())
    await waitFor(() => expect(transcribeUnsaved).toHaveBeenCalled())
    fireEvent.click(screen.getByText('Cancel'))
    expect(cancelReprocess).toHaveBeenCalledWith('file')
    fail(new Error('This transcription was cancelled.'))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Cancelled.'))
    expect(screen.queryByTestId('recordings-action-error')).toBeNull()
  })
})
