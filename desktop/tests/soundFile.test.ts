import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ entry: null as null | { status: string }, running: false, settings: {} as { keepText?: boolean }, transcribeAudio: vi.fn(), saveTextOnly: vi.fn(async () => ({})), updateRecording: vi.fn(async () => null), saveRecording: vi.fn(async (_bytes: Buffer, metadata: object) => ({ id: 'rec-1', ...metadata })) }))
vi.mock('../src/main/recordingStore', () => ({ saveRecording: h.saveRecording, saveTextOnly: h.saveTextOnly, getRecording: () => h.entry, updateRecording: h.updateRecording }))
vi.mock('../src/main/recordingDrafts', () => ({ INTERRUPTED_MESSAGE: 'Interrupted' }))
vi.mock('../src/main/reprocess', () => ({ isBeingTranscribed: () => h.running, cancellable: (_id: string, work: () => unknown) => work() }))
vi.mock('../src/main/transcribe', () => ({ transcribeAudio: h.transcribeAudio }))
vi.mock('../src/main/conversationRecording', () => ({ NOTHING_RECOGNISED: 'No speech was recognised' }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings }))
vi.mock('../src/main/stt/chosen', () => ({ chosenProviders: () => ['groq'] }))
import { addSoundFile, leftWaiting, transcribeUnsavedFile } from '../src/main/addFile'
import { withSignal } from '../src/main/stt/cancel'
import { MAX_SOUND_FILE, nameByContent, refusedByContent, refusedByName, soundKind, TOO_LARGE, WRONG_INSIDE, WRONG_KIND } from '../src/shared/soundFile'

const bytes = (...parts: (string | number)[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => (typeof p === 'number' ? [p] : [...p].map((c) => c.charCodeAt(0)))))
const WAV = bytes('RIFF', 1, 2, 3, 4, 'WAVEfmt ')
const files = {
  wav: WAV, ogg: bytes('OggS', 0, 2), flac: bytes('fLaC'), webm: bytes(0x1a, 0x45, 0xdf, 0xa3), m4a: bytes(0, 0, 0, 0x20, 'ftypM4A ')
}
beforeEach(() => { vi.clearAllMocks(); h.settings = {} })

it('knows a file by its bytes', () => {
  for (const [kind, file] of Object.entries(files)) expect(soundKind(file)).toBe(kind)
  expect(soundKind(bytes('ID3', 4, 0))).toBe('mp3')
  for (const second of [0xfb, 0xf3, 0xe3, 0xfa]) expect(soundKind(bytes(0xff, second, 0x90, 0))).toBe('mp3')
  expect(soundKind(bytes(0xff, 0xf1, 0x50, 0x80))).toBeNull() // AAC without a container
  for (const other of [bytes('%PDF-1.7'), bytes('PK', 3, 4), bytes('RIFF', 0, 0, 0, 0, 'AVI LIST'), bytes(0xff, 0xfe, 0x41, 0), new Uint8Array(0), null]) expect(soundKind(other)).toBeNull()
})

it('gives the provider a name that fits, and leaves our own recordings alone', () => {
  expect(nameByContent('recording-1.webm', files.ogg)).toBe('recording-1.ogg')
  expect(nameByContent('recording-1.webm', bytes('ID3', 4))).toBe('recording-1.mp3')
  expect(nameByContent('recording-1.webm', files.webm)).toBe('recording-1.webm')
  expect(nameByContent('audio.wav', WAV)).toBe('audio.wav')
  expect(nameByContent('recording-1.webm', bytes('what'))).toBe('recording-1.webm')
})

it('refuses by name and size before it is read', () => {
  for (const name of ['Rozmowa z Łucją – żółć.MP3', 'PTT-20270102-WA0001.opus', 'a.b.m4a', 'x.wav', 'x.ogg']) expect(refusedByName(name, MAX_SOUND_FILE)).toBeNull()
  for (const name of ['x.pdf', 'mp3', 'x.mp3.exe', 'x']) expect(refusedByName(name, 1)).toBe(WRONG_KIND)
  expect(refusedByName('x.mp3', MAX_SOUND_FILE + 1)).toBe(TOO_LARGE)
  expect(refusedByName('x.mp3', 0)).toMatch(/^This file is empty\./)
})

it('refuses by content what only has the right name', () => {
  for (const wrong of [bytes('%PDF-1.7 and so on'), files.webm, files.flac]) expect(refusedByContent(wrong)).toBe(WRONG_INSIDE)
  expect(refusedByContent(WAV)).toBeNull()
})

it('a file waits in the history, and nobody has got it yet', async () => {
  await addSoundFile(WAV, 12.345)
  expect(h.saveRecording).toHaveBeenCalledWith(Buffer.from(WAV), { duration: 12.3, provider: 'groq', audioWentTo: [], fromFile: true })
  await addSoundFile(WAV, 'long')
  await addSoundFile(WAV, 1e11) // what a forged header says would stay in the costs
  for (const call of [1, 2]) expect(h.saveRecording.mock.calls[call][1]).toMatchObject({ duration: 0 })
})

it('the main process checks again, whatever a window sends', async () => {
  const large = new Uint8Array(MAX_SOUND_FILE + 1)
  large.set(WAV)
  await expect(addSoundFile(large, 1)).rejects.toThrow(TOO_LARGE)
  await expect(addSoundFile(bytes('%PDF'), 1)).rejects.toThrow(WRONG_INSIDE)
  for (const sent of ['C:/secret.mp3', null, [1], { length: 4 }]) await expect(addSoundFile(sent, 1)).rejects.toThrow(TypeError)
  expect(h.saveRecording).not.toHaveBeenCalled()
})

it('a window that is closed before it asked for the text leaves no "Processing..." behind', async () => {
  h.entry = { status: 'pending' }
  h.running = true
  expect(await leftWaiting('rec-1')).toBe(false)
  h.running = false
  expect(await leftWaiting('rec-1')).toBe(true)
  expect(h.updateRecording).toHaveBeenCalledExactlyOnceWith('rec-1', { status: 'failed', error: 'Interrupted' })
  for (const entry of [{ status: 'completed' }, null]) {
    h.entry = entry
    expect(await leftWaiting('rec-1')).toBe(false)
  }
})

it('who saves no recordings gets the text, and nothing is written', async () => {
  h.transcribeAudio.mockResolvedValue(' Dzień dobry. ')
  expect(await transcribeUnsavedFile(WAV, 61.5, null)).toEqual({ text: 'Dzień dobry.', inHistory: false })
  expect(h.transcribeAudio).toHaveBeenCalledWith(Buffer.from(WAV), 'file.webm', null, null, { ofTheUser: true, seconds: 61.5, onAsk: expect.any(Function) })
  for (const write of [h.saveRecording, h.saveTextOnly, h.updateRecording]) expect(write).not.toHaveBeenCalled()
})

it('who keeps only the text gets only that into the history, with who heard it', async () => {
  h.settings = { keepText: true }
  h.transcribeAudio.mockImplementation(async (...args: [unknown, unknown, unknown, unknown, { onAsk: (place: string) => void }]) => {
    for (const place of ['Groq', 'Groq', 'OpenAI']) args[4].onAsk(place)
    return 'Dzień dobry.'
  })
  expect(await transcribeUnsavedFile(WAV, 61.5, new Uint8Array([1]))).toEqual({ text: 'Dzień dobry.', inHistory: true })
  expect(h.saveTextOnly).toHaveBeenCalledWith({ text: 'Dzień dobry.', duration: 61.5, provider: 'groq', audioWentTo: ['Groq', 'OpenAI'] })
  expect(h.transcribeAudio.mock.calls[0][3]).toEqual({ buffer: Buffer.from([1]), filename: 'audio.wav' })
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  h.saveTextOnly.mockRejectedValueOnce(new Error('disk full'))
  expect(await transcribeUnsavedFile(WAV, 1, null)).toEqual({ text: 'Dzień dobry.', inHistory: false })
})

it('deleted while the AI cleans the text up: it does not come into the history afterwards', async () => {
  h.settings = { keepText: true }
  h.transcribeAudio.mockImplementation(async () => 'Raw text.')
  await expect(withSignal(AbortSignal.abort(), () => transcribeUnsavedFile(WAV, 1, null))).rejects.toThrow('cancelled')
  expect(h.saveTextOnly).not.toHaveBeenCalled()
})

it('without words, or refused, there is nothing in the history either', async () => {
  h.settings = { keepText: true }
  h.transcribeAudio.mockResolvedValue(' ')
  await expect(transcribeUnsavedFile(WAV, 1, null)).rejects.toThrow('No speech')
  await expect(transcribeUnsavedFile(bytes('%PDF'), 1, null)).rejects.toThrow(WRONG_INSIDE)
  expect(h.transcribeAudio).toHaveBeenCalledTimes(1)
  expect(h.saveTextOnly).not.toHaveBeenCalled()
})
