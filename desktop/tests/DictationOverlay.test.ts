// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../src/renderer/hooks/useDictation', () => ({
  useDictation: () => ({
    startRecording: vi.fn(), startOutputRecording: vi.fn(), startConversation: vi.fn(), stopAndTranscribe: vi.fn().mockResolvedValue(undefined),
    cancelRecording: vi.fn(), isRecording: true, lastWordCount: null
  })
}))
import { DictationOverlay } from '../src/renderer/components/dictation/DictationOverlay'

const listeners: Record<string, (value?: unknown) => void> = {}
const load = vi.fn()
const requestCancel = vi.fn()
const decideUnsaved = vi.fn()
const requestUndo = vi.fn()

beforeEach(() => {
  load.mockReset()
  requestCancel.mockReset()
  decideUnsaved.mockReset()
  const on = (name: string) => (cb: (value?: unknown) => void) => { listeners[name] = cb; return () => {} }
  // @ts-expect-error only what this component uses
  window.api = {
    settings: { load },
    dictation: { requestCancel, decideUnsaved, requestUndo, ...Object.fromEntries(['onWaitingSaved', 'onUndoOffer', 'onUnsaved', 'onStateChanged', 'onOverlayInfo', 'onActivate', 'onActivateOutput', 'onDeactivate', 'onCancel', 'onMicLive', 'onPasted', 'onActivateConversation'].map((n) => [n, on(n)])) }
  }
})
afterEach(cleanup)
const tell = (name: string, value?: unknown): void => act(() => listeners[name](value))

describe('the recording bar', () => {
  const info = { sourceName: 'System Default', stopHotkey: 'F9', recordingType: 'input' }

  it('says "on-device" only while every provider that may get the audio is on this computer', async () => {
    const settings = { providerChain: ['selfhosted', 'groq'], openaiBaseUrl: 'http://127.0.0.1:8178', groqApiKey: '' }
    load.mockResolvedValue(settings)
    render(createElement(DictationOverlay))
    tell('onStateChanged', 'recording')
    tell('onActivate', 1)
    await waitFor(() => expect(screen.getByText('on-device')).toBeTruthy())

    load.mockResolvedValue({ ...settings, groqApiKey: 'gsk-1' })
    tell('onActivate', 2)
    await waitFor(() => expect(screen.queryByText('on-device')).toBeNull())
  })

  it('does not keep "on-device" of the last recording when the settings cannot be read', async () => {
    load.mockResolvedValue({ providerChain: ['selfhosted'], openaiBaseUrl: 'http://localhost:8178' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(createElement(DictationOverlay))
    tell('onStateChanged', 'recording')
    tell('onActivate', 1)
    await waitFor(() => expect(screen.getByText('on-device')).toBeTruthy())
    load.mockRejectedValue(new Error('locked'))
    tell('onActivate', 2)
    await waitFor(() => expect(screen.queryByText('on-device')).toBeNull())
  })

  it('a dictation can be cancelled while it is transcribed; a conversation is only being saved then', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onStateChanged', 'transcribing')
    tell('onOverlayInfo', { ...info, canCancel: true })
    const button = screen.getByText('Cancel')
    expect(button.title).toBe('Cancel') // Escape belongs to the other programs by now
    fireEvent.click(button)
    expect(requestCancel).toHaveBeenCalledTimes(1)
    tell('onOverlayInfo', { ...info, conversation: true })
    expect(screen.queryByText('Cancel')).toBeNull()
  })

  it('one that is in Recordings can be tried again or closed, and the bar does not say that it would be deleted', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onWaitingSaved', true)
    tell('onUnsaved', 1)
    expect(screen.getByText('Try again')).toBeTruthy()
    expect(screen.queryByText('Save')).toBeNull()
    expect(screen.queryByText('Discard')).toBeNull()
    fireEvent.click(screen.getByText('Close'))
    expect(decideUnsaved).toHaveBeenCalledWith('discard')
  })

  it('offers "Undo" after a cancel, and a new recording takes it away', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onUndoOffer', true)
    fireEvent.click(screen.getByText('Undo'))
    expect(requestUndo).toHaveBeenCalledTimes(1)
    tell('onStateChanged', 'recording')
    expect(screen.queryByText('Undo')).toBeNull()
  })

  it('offers what can be done with a recording that gave no text and is not saved', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onUnsaved', 1)
    expect(screen.getByText('Not transcribed')).toBeTruthy()
    fireEvent.click(screen.getByText('Try again'))
    fireEvent.click(screen.getByText('Save'))
    expect(decideUnsaved.mock.calls).toEqual([['retry'], ['save']])

    fireEvent.click(screen.getByText('Discard'))
    expect(decideUnsaved).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText('Really?'))
    expect(decideUnsaved).toHaveBeenLastCalledWith('discard')

    tell('onStateChanged', 'recording')
    expect(screen.queryByText('Try again')).toBeNull()
    tell('onStateChanged', 'idle')
    tell('onUnsaved', 2)
    expect(screen.getByText('2 not transcribed')).toBeTruthy()
    tell('onUnsaved', 0)
    expect(screen.queryByText('Try again')).toBeNull()
  })

  it('says that the silence is about to end it, and afterwards that the silence did', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onStateChanged', 'recording')
    tell('onOverlayInfo', info)
    tell('onOverlayInfo', { endsIn: 2 })
    expect(screen.getByTestId('overlay-hint').textContent).toContain('Silence: ends in 2 s')
    tell('onOverlayInfo', { endsIn: null })
    expect(screen.getByTestId('overlay-hint').textContent).not.toContain('Silence')
    tell('onOverlayInfo', { bySilence: true })
    tell('onStateChanged', 'transcribing')
    expect(screen.getByText('Silence. Transcribing...')).toBeTruthy()
  })

  it('shows the notice while it is transcribing, and goes back to the usual text', () => {
    load.mockResolvedValue({})
    render(createElement(DictationOverlay))
    tell('onStateChanged', 'transcribing')
    tell('onOverlayInfo', info)
    expect(screen.getByText('Transcribing...')).toBeTruthy()
    tell('onOverlayInfo', { notice: 'Still transcribing. Press again to cancel.' })
    expect(screen.getByText('Still transcribing. Press again to cancel.')).toBeTruthy()
    tell('onOverlayInfo', { notice: null })
    expect(screen.getByText('Transcribing...')).toBeTruthy()
  })
})
