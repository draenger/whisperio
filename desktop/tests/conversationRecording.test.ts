import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = vi.hoisted(() => ({ getRecording: vi.fn(), getRecordingAudio: vi.fn(), updateRecording: vi.fn(async (_id: string, u: object) => u) }))
const transcribeConversation = vi.hoisted(() => vi.fn())
vi.mock('../src/main/recordingStore', () => store)
vi.mock('../src/main/transcribe', () => ({ transcribeConversation }))
import { transcribeStoredConversation } from '../src/main/conversationRecording'

beforeEach(() => {
  vi.clearAllMocks()
  store.getRecording.mockReturnValue({ id: 'c1', filename: 'c1.webm', speakerNames: { a: 'Ann' } })
  store.getRecordingAudio.mockReturnValue(Buffer.from('audio'))
})

describe('transcribeStoredConversation', () => {
  it('fills in the speakers and keeps names given earlier', async () => {
    transcribeConversation.mockResolvedValue({ segments: [{ speaker: 'a', start: 0, end: 1, text: 'Hi' }], text: 'Hi' })
    expect(await transcribeStoredConversation('c1')).toMatchObject({ status: 'completed', transcription: expect.stringContaining('Ann'), error: undefined })
  })

  it('marks the stored recording as failed and keeps it when the provider fails', async () => {
    transcribeConversation.mockRejectedValue(new Error('no answer'))
    expect(await transcribeStoredConversation('c1')).toEqual({ status: 'failed', error: 'no answer' })
  })

  it('a failed second attempt leaves the earlier text as it was', async () => {
    store.getRecording.mockReturnValue({ id: 'c1', filename: 'c1.webm', status: 'completed', transcription: 'Ann: Hi' })
    transcribeConversation.mockRejectedValue(new Error('no answer'))
    await expect(transcribeStoredConversation('c1')).rejects.toThrow('no answer')
    expect(store.updateRecording).not.toHaveBeenCalled()
  })

  it('an answer without words leaves an earlier text alone, and is named without one', async () => {
    transcribeConversation.mockResolvedValue({ segments: [], text: ' ' })
    expect(await transcribeStoredConversation('c1')).toMatchObject({ status: 'completed', transcription: '', error: 'No speech was recognised' })
    store.updateRecording.mockClear()
    store.getRecording.mockReturnValue({ id: 'c1', filename: 'c1.webm', status: 'completed', transcription: 'Ann: Hi' })
    await expect(transcribeStoredConversation('c1')).rejects.toThrow('No speech was recognised')
    expect(store.updateRecording).not.toHaveBeenCalled()
  })

  it('says that the audio file is gone', async () => {
    store.getRecordingAudio.mockReturnValue(null)
    expect(await transcribeStoredConversation('c1')).toEqual({ status: 'failed', error: expect.stringContaining('audio file') })
  })

  it('does nothing for a recording that was deleted', async () => {
    store.getRecording.mockReturnValue(null)
    expect(await transcribeStoredConversation('c1')).toBeNull()
    expect(store.updateRecording).not.toHaveBeenCalled()
  })
})
