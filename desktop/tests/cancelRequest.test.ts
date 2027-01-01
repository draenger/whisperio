import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/** "Cancel" ends the request that is on its way, and nobody else gets the audio. */
const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, request: vi.fn(), fetch: vi.fn(), failed: vi.fn(), recorded: vi.fn() }))
vi.mock('electron', () => ({ net: { request: h.request }, app: { isPackaged: true } }))
vi.mock('../src/main/secure/keyAccessor', () => ({ getEffectiveSettings: () => h.settings }))
vi.mock('../src/main/usageTracker', () => ({ recordSTT: vi.fn(), estimateAudioSeconds: () => 1 }))
vi.mock('../src/main/recordingStore', () => ({ noteAudioWentTo: vi.fn(), getRecording: vi.fn(), updateRecording: vi.fn() }))
vi.mock('../src/main/keyStates', () => ({ noteTranscriptionAnswer: vi.fn() }))
vi.mock('../src/main/errorHandler', () => ({
  recordTranscriptionError: h.recorded, notifyTranscriptionFailure: h.failed, notifyError: vi.fn(),
  describeTranscriptionError: (e: Error) => ({ message: e.message })
}))

import { transcribeAudio } from '../src/main/transcribe'
import { cancelDictationRequest, withCancel } from '../src/main/stt/cancel'
import { friendlyError } from '../src/shared/errorText'

const KEYS = { openaiApiKey: 'k', elevenlabsApiKey: 'k', groqApiKey: 'k', mistralApiKey: 'k', deepgramApiKey: 'k', assemblyaiApiKey: 'k', replicateApiKey: 'k', customVocabulary: '', removedDefaultVocabulary: [] }
const AUDIO = Buffer.from('audio')
let session = 0
const hanging = (): Record<string, ReturnType<typeof vi.fn>> => ({ on: vi.fn(), setHeader: vi.fn(), write: vi.fn(), end: vi.fn(), abort: vi.fn() })
const dictate = (): Promise<string> => withCancel(++session, () => transcribeAudio(AUDIO, 'a.webm', null, null, { fromDictation: true }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', h.fetch) // what netFetch is in tests (setup.ts)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('cancelling a dictation', () => {
  it.each(['openai', 'elevenlabs', 'groq', 'mistral', 'deepgram'])('%s: the request is ended, and the next provider is not asked', async (id) => {
    h.settings = { ...KEYS, providerChain: [id, id === 'groq' ? 'openai' : 'groq'] }
    const request = hanging()
    h.request.mockReturnValue(request)
    const outcome = dictate().catch((e: Error) => e.message)
    await vi.waitFor(() => expect(request.end).toHaveBeenCalled())
    cancelDictationRequest(session)
    expect(await outcome).toBe('You cancelled this transcription.')
    expect(request.abort).toHaveBeenCalledTimes(1)
    expect(h.request).toHaveBeenCalledTimes(1)
    expect([h.failed.mock.calls, h.recorded.mock.calls]).toEqual([[], []]) // the person knows
  })

  it.each(['assemblyai', 'replicate'])('%s: the same', async (id) => {
    h.settings = { ...KEYS, providerChain: [id, 'groq'] }
    h.fetch.mockImplementation((_url: string, init: RequestInit) => new Promise((_ok, fail) => init.signal!.addEventListener('abort', () => fail(new Error('This operation was aborted')))))
    const outcome = dictate().catch((e: Error) => e.message)
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalled())
    cancelDictationRequest(session)
    expect(await outcome).toBe('You cancelled this transcription.')
    expect(h.request).not.toHaveBeenCalled()
    expect([h.failed.mock.calls, h.recorded.mock.calls]).toEqual([[], []])
  })

  it('cancelled before anything was sent: nothing is', async () => {
    h.settings = { ...KEYS, providerChain: ['openai'] }
    cancelDictationRequest(session + 1)
    await expect(dictate()).rejects.toThrow('You cancelled this transcription.')
    expect(h.request).not.toHaveBeenCalled()
  })

  it('leaves another recording alone', async () => {
    h.settings = { ...KEYS, providerChain: ['openai'] }
    const request = hanging()
    h.request.mockReturnValue(request)
    void dictate().catch(() => {})
    await vi.waitFor(() => expect(request.end).toHaveBeenCalled())
    cancelDictationRequest(session - 1)
    expect(request.abort).not.toHaveBeenCalled()
  })

  it('the history says it in plain words', () => {
    expect(friendlyError("Error invoking remote method 'dictation:transcribe': CancelledError: You cancelled this transcription.")).toBe('You cancelled this transcription.')
  })
})
