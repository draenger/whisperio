import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = vi.hoisted(() => ({ getRecording: vi.fn(), getRecordingAudio: vi.fn(), updateRecording: vi.fn(async (_id: string, u: object) => u), deleteAudio: vi.fn(async () => true) }))
const settings = vi.hoisted(() => ({ saveRecordings: true }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => settings }))
const transcribeAudio = vi.hoisted(() => vi.fn())
const transcribeStoredConversation = vi.hoisted(() => vi.fn())
vi.mock('../src/main/recordingStore', () => store)
vi.mock('../src/main/transcribe', () => ({ transcribeAudio }))
vi.mock('../src/main/conversationRecording', () => ({ transcribeStoredConversation, AUDIO_GONE_MESSAGE: 'The audio file is gone.', NOTHING_RECOGNISED: 'No speech was recognised' }))
vi.mock('../src/main/stt/parakeet', () => ({ parakeetAllowed: () => false }))
vi.mock('../src/main/stt/parakeetModel', () => ({ isParakeetModelReady: () => false }))
import { cancelAllReprocess, cancelReprocess, reprocessRecording } from '../src/main/reprocess'
import { onCancelled } from '../src/main/stt/cancel'

const WEBM = Buffer.from('webm')
beforeEach(() => {
  vi.clearAllMocks()
  store.getRecording.mockReturnValue({ id: 'r1', filename: 'r1.webm', provider: 'openai' })
  store.getRecordingAudio.mockReturnValue(WEBM)
})

describe('a file of the user', () => {
  const file = { id: 'r1', filename: 'r1.webm', provider: 'openai', status: 'pending', duration: 61.5, fromFile: true }
  beforeEach(() => { store.getRecording.mockReturnValue(file); settings.saveRecordings = true })

  it('its known length goes along, and the copy stays', async () => {
    transcribeAudio.mockResolvedValue('text')
    await reprocessRecording('r1')
    expect(transcribeAudio.mock.calls[0][4]).toEqual({ recordingId: 'r1', ofTheUser: true, seconds: 61.5 })
    expect(store.deleteAudio).not.toHaveBeenCalled()
  })

  it('who keeps no recordings keeps no copy, but only once there is a text', async () => {
    settings.saveRecordings = false
    transcribeAudio.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED')).mockResolvedValueOnce('text')
    expect(await reprocessRecording('r1')).toMatchObject({ status: 'failed' })
    expect(store.deleteAudio).not.toHaveBeenCalled()
    expect(await reprocessRecording('r1')).toMatchObject({ status: 'completed', transcription: 'text' })
    expect(store.deleteAudio).toHaveBeenCalledWith('r1')
    store.getRecording.mockReturnValue({ ...file, fromFile: undefined })
    transcribeAudio.mockResolvedValueOnce('text')
    await reprocessRecording('r1')
    expect(store.deleteAudio).toHaveBeenCalledTimes(1)
  })

  it('a copy that another program holds does not turn the text into a failure', async () => {
    settings.saveRecordings = false
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    transcribeAudio.mockResolvedValueOnce('text')
    store.deleteAudio.mockRejectedValueOnce(Object.assign(new Error("EBUSY: unlink 'C:/x'"), { code: 'EBUSY' }))
    expect(await reprocessRecording('r1')).toMatchObject({ status: 'completed', transcription: 'text' })
    expect(store.updateRecording).toHaveBeenCalledTimes(1)
  })

  it('"Delete All" ends every request', async () => {
    transcribeAudio.mockImplementation(() => new Promise((_ok, fail) => onCancelled(fail)))
    const asked = [reprocessRecording('r1'), reprocessRecording('r2')]
    cancelAllReprocess()
    for (const one of asked) expect(await one).toMatchObject({ error: 'This transcription was cancelled.' })
  })

  it('Cancel ends the request of this one, and it can be sent again', async () => {
    transcribeAudio.mockImplementationOnce(() => new Promise((_ok, fail) => onCancelled(fail)))
    const asked = reprocessRecording('r1')
    cancelReprocess('another')
    cancelReprocess('r1')
    expect(await asked).toEqual({ status: 'failed', error: 'This transcription was cancelled.' })
    transcribeAudio.mockResolvedValueOnce('text')
    expect(await reprocessRecording('r1')).toMatchObject({ transcription: 'text' })
  })
})

describe('reprocessRecording', () => {
  it('hands the WAV copy on and stores the new text', async () => {
    transcribeAudio.mockResolvedValue('new text')
    expect(await reprocessRecording('r1', new Uint8Array([1, 2]))).toEqual({ status: 'completed', transcription: 'new text', error: undefined })
    expect(transcribeAudio).toHaveBeenCalledWith(WEBM, 'r1.webm', null, { buffer: Buffer.from([1, 2]), filename: 'audio.wav' }, { recordingId: 'r1' })
  })

  it('sends it only to the engine the user picked, and remembers who made the text', async () => {
    transcribeAudio.mockResolvedValue('new text')
    expect(await reprocessRecording('r1', null, 'groq')).toMatchObject({ transcription: 'new text', provider: 'groq' })
    expect(transcribeAudio.mock.calls[0][4]).toEqual({ only: 'groq', recordingId: 'r1' })
    await expect(reprocessRecording('r1', null, 'toString')).rejects.toThrow('Unknown provider')
    await expect(reprocessRecording('r1', null, { id: 'groq' })).rejects.toThrow('Unknown provider')
    store.getRecording.mockReturnValue({ id: 'c1', filename: 'c1.webm', provider: 'conversation' })
    await reprocessRecording('c1', null, 'deepgram')
    expect(transcribeStoredConversation).toHaveBeenCalledWith('c1', 'deepgram')
    expect(transcribeAudio).toHaveBeenCalledTimes(1)
  })

  it('a failure leaves an earlier text as it was, and the caller hears about it', async () => {
    store.getRecording.mockReturnValue({ id: 'r1', filename: 'r1.webm', provider: 'openai', status: 'completed', transcription: 'old text' })
    transcribeAudio.mockRejectedValue(new Error('OpenAI API error 500'))
    await expect(reprocessRecording('r1')).rejects.toThrow('OpenAI API error 500')
    expect(store.updateRecording).not.toHaveBeenCalled()
  })

  it('a failure without an earlier text is stored', async () => {
    transcribeAudio.mockRejectedValue(new Error('OpenAI API error 500'))
    expect(await reprocessRecording('r1')).toEqual({ status: 'failed', error: 'OpenAI API error 500' })
  })

  it('says that the audio file is gone instead of doing nothing', async () => {
    store.getRecordingAudio.mockReturnValue(null)
    expect(await reprocessRecording('r1')).toEqual({ status: 'failed', error: expect.stringContaining('audio file') })
    store.getRecording.mockReturnValue({ id: 'r1', filename: 'r1.webm', provider: 'openai', transcription: 'old text' })
    await expect(reprocessRecording('r1')).rejects.toThrow('audio file')
    expect(transcribeAudio).not.toHaveBeenCalled()
  })

  it.each(['', '  ', '\n'])('an answer without words (%j) leaves an earlier text alone and says so', async (answer) => {
    transcribeAudio.mockResolvedValue(answer)
    store.getRecording.mockReturnValue({ id: 'r1', filename: 'r1.webm', provider: 'openai', transcription: 'old text' })
    await expect(reprocessRecording('r1')).rejects.toThrow('No speech was recognised')
    expect(store.updateRecording).not.toHaveBeenCalled()
    store.getRecording.mockReturnValue({ id: 'r1', filename: 'r1.webm', provider: 'openai' })
    expect(await reprocessRecording('r1')).toEqual({ status: 'completed', transcription: '', error: 'No speech was recognised' })
  })

  it('the same recording is not sent twice at once, whichever window asks', async () => {
    let done!: (t: string) => void
    transcribeAudio.mockImplementation(() => new Promise((r) => { done = r }))
    const first = reprocessRecording('r1')
    await expect(reprocessRecording('r1')).rejects.toThrow('already being transcribed')
    done('text')
    await first
    expect(transcribeAudio).toHaveBeenCalledTimes(1)
    transcribeAudio.mockResolvedValue('again')
    expect(await reprocessRecording('r1')).toMatchObject({ transcription: 'again' })
  })
})
