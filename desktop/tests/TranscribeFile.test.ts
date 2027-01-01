// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const soundSeconds = vi.hoisted(() => vi.fn(async () => 61.5))
vi.mock('../src/renderer/audio/soundSeconds', () => ({ soundSeconds }))
import { RecordingsView } from '../src/renderer/components/recordings/RecordingsPanel'
import { MAX_SOUND_FILE } from '../src/shared/soundFile'

const addFile = vi.fn()
const reprocess = vi.fn()
const cancelReprocess = vi.fn(async () => {})
const mp3 = (name = 'Wiadomość głosowa – Łódź.mp3'): File => new File([new Uint8Array([0x49, 0x44, 0x33, 4, 0])], name)
const onWindows = (yes: boolean): void => { Object.defineProperty(navigator, 'platform', { value: yes ? 'Win32' : 'MacIntel', configurable: true }) }

beforeEach(() => {
  vi.clearAllMocks()
  onWindows(true)
  addFile.mockResolvedValue({ id: 'rec-file' })
  reprocess.mockResolvedValue({ id: 'rec-file', status: 'completed' })
  // @ts-expect-error only what this view asks for
  window.api = {
    recordings: { list: vi.fn(async () => []), addFile, reprocess, cancelReprocess, onChanged: () => () => {} },
    settings: { load: vi.fn(async () => ({ providerChain: ['openai'] })) },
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
    ['another kind with the right name', [new File(['%PDF-1.7'], 'umowa.mp3')], /can transcribe mp3, m4a, wav and ogg/],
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
  expect(screen.getByText('Transcribe a file')).toHaveProperty('disabled', true)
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
