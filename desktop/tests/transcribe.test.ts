import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

const mockLoadSettings = vi.fn()
vi.mock('../src/main/settingsManager', () => ({
  loadSettings: (...args: unknown[]) => mockLoadSettings(...args),
  // The default/soft-delete merge is unit-tested in settingsManager.test.ts.
  // Here we isolate the provider wire-format: the effective vocab is just the
  // custom terms the test supplies.
  getActiveVocabulary: (settings: { customVocabulary?: string }) =>
    settings.customVocabulary?.trim() || ''
}))

// Helper: create a mock net.request that resolves with given status + body
function createMockNetRequest(statusCode: number, body: string) {
  const requestListeners: Record<string, ((...args: unknown[]) => void)[]> = {}
  const responseListeners: Record<string, ((...args: unknown[]) => void)[]> = {}

  const mockResponse = {
    statusCode,
    on(event: string, handler: (...args: unknown[]) => void) {
      if (!responseListeners[event]) responseListeners[event] = []
      responseListeners[event].push(handler)
    }
  }

  const mockRequest = {
    setHeader: vi.fn(),
    write: vi.fn(),
    end: vi.fn(() => {
      queueMicrotask(() => {
        for (const h of requestListeners['response'] || []) h(mockResponse)
        queueMicrotask(() => {
          for (const h of responseListeners['data'] || []) h(Buffer.from(body))
          for (const h of responseListeners['end'] || []) h()
        })
      })
    }),
    on(event: string, handler: (...args: unknown[]) => void) {
      if (!requestListeners[event]) requestListeners[event] = []
      requestListeners[event].push(handler)
      return mockRequest
    }
  }

  return mockRequest
}

const mockNetRequest = vi.fn()
vi.mock('electron', () => ({
  net: {
    request: (...args: unknown[]) => mockNetRequest(...args)
  },
  Notification: class MockNotification {
    static isSupported = () => false
    show = vi.fn()
  },
  BrowserWindow: {
    getAllWindows: () => []
  }
}))

import {
  transcribeAudio,
  cleanupOnDemand,
  rewriteClipboardForCommand,
  buildCleanupCandidates,
  __resetCleanupCandidatesCacheForTests,
  NotConfiguredError
} from '../src/main/transcribe'
import type { AppSettings } from '../src/main/settingsManager'

// buildCleanupCandidates() memoizes its candidate chain by a settings
// fingerprint (see the availability-cache-defeated-per-call fix) so that
// each LLMProvider's own 30s AvailabilityCache survives across calls. That
// cache is keyed on real Date.now(), so leaving it populated across
// unrelated test cases that happen to share a fingerprint could leak
// availability state between them — reset it before every test here.
beforeEach(() => {
  __resetCleanupCandidatesCacheForTests()
})

const WAV_BUF = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVEfmt ')])
// Live dictation sends a WAV rendition alongside the WebM; whisper.cpp (selfhosted) needs it (#54).
const LIVE_WAV = { buffer: WAV_BUF, filename: 'audio.wav' }

describe('transcribeAudio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('throws when API key is empty', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: '', transcriptionPrompt: '' })
    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'No OpenAI API key configured'
    )
  })

  it('builds correct multipart form data with file, model, and prompt', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: 'My prompt' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'hello' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio-data'), 'recording.webm')

    const writtenBody = mockReq.write.mock.calls[0][0] as Buffer
    const bodyStr = writtenBody.toString()
    expect(bodyStr).toContain('name="file"')
    expect(bodyStr).toContain('filename="recording.webm"')
    expect(bodyStr).toContain('name="model"')
    expect(bodyStr).toContain('\r\ngpt-transcribe\r\n')
    expect(bodyStr).toContain('name="prompt"')
    expect(bodyStr).toContain('My prompt')
  })

  it('a file of the user goes out under an ending that fits it, because OpenAI goes by that', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'hello' }))
    mockNetRequest.mockReturnValue(mockReq)
    await transcribeAudio(Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]), 'recording-1.webm')
    expect((mockReq.write.mock.calls[0][0] as Buffer).toString('latin1')).toContain('filename="recording-1.mp3"\r\nContent-Type: audio/mpeg')
  })

  it('sets Authorization header with Bearer token', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-mykey', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'hi' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'test.webm')
    expect(mockReq.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer sk-mykey')
  })

  describe('the OpenAI models', () => {
    const openai = { providerChain: ['openai'], openaiApiKey: 'sk-test', transcriptionPrompt: '', transcriptionLanguage: 'pl' }
    /** Answers in order; gives back what was sent. */
    const answers = (...list: [number, string][]): string[] => {
      const sent: string[] = []
      mockNetRequest.mockImplementation(() => {
        const [status, body] = list[sent.length] ?? [500, '']
        const req = createMockNetRequest(status, body)
        sent.push('')
        const at = sent.length - 1
        req.write.mockImplementation((b: Buffer) => { sent[at] = b.toString() })
        return req
      })
      return sent
    }
    const ok: [number, string] = [200, '{"text":"hi","languages":[{"code":"pl"}]}']
    const missing: [number, string] = [404, '{"error":{"code":"model_not_found"}}']
    beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 2)) })
    afterEach(() => { vi.restoreAllMocks() })

    it('sends the language to the new model as a list, and never as the old field', async () => {
      mockLoadSettings.mockReturnValue(openai)
      const sent = answers(ok)
      expect(await transcribeAudio(Buffer.from('a'), 'a.webm')).toBe('hi')
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain('name="languages[]"\r\n\r\npl\r\n')
      expect(sent[0]).not.toContain('name="language"')
    })

    it('goes back to the old model once when the new one does not exist, and then starts with it', async () => {
      mockLoadSettings.mockReturnValue({ ...openai, openaiApiKey: 'sk-old' })
      let sent = answers(missing, ok)
      expect(await transcribeAudio(Buffer.from('a'), 'a.webm')).toBe('hi')
      expect(sent[1]).toContain('\r\ngpt-4o-transcribe\r\n')
      expect(sent[1]).toContain('name="language"\r\n\r\npl\r\n')
      expect(sent[1]).not.toContain('languages[]')
      sent = answers(ok)
      await transcribeAudio(Buffer.from('a'), 'a.webm')
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain('\r\ngpt-4o-transcribe\r\n')
      // The old one is switched off while the app is running.
      sent = answers(missing, ok)
      expect(await transcribeAudio(Buffer.from('a'), 'a.webm')).toBe('hi')
      expect(sent[1]).toContain('\r\ngpt-transcribe\r\n')
    })

    // A busy provider is asked once more (retry.test.ts), but only a refused request tries the old model.
    it.each([[401, 1, false], [429, 2, false], [500, 2, false], [400, 2, true]])('after HTTP %i it is asked %i time(s), with the old model: %s', async (status, times, old) => {
      mockLoadSettings.mockReturnValue(openai)
      const sent = answers([status, ''], [status === 400 ? 500 : status, ''])
      await expect(transcribeAudio(Buffer.from('a'), 'a.webm')).rejects.toThrow(`OpenAI API error ${status}`)
      expect(sent).toHaveLength(times)
      expect(sent.some((body) => body.includes('\r\ngpt-4o-transcribe\r\n'))).toBe(old)
    })

    it('does not try the old model after it was switched off', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 1, 26))
      mockLoadSettings.mockReturnValue(openai)
      const sent = answers(missing)
      await expect(transcribeAudio(Buffer.from('a'), 'a.webm')).rejects.toThrow('404')
      expect(sent).toHaveLength(1)
    })
  })

  it('throws on non-200 status code', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(401, '{"error":"unauthorized"}')
    mockNetRequest.mockReturnValue(mockReq)

    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'OpenAI API error 401'
    )
  })

  it('throws on unparseable JSON response', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, 'not-json')
    mockNetRequest.mockReturnValue(mockReq)

    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'Failed to parse transcription response'
    )
  })

  it('returns text from valid response', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'Hello world' }))
    mockNetRequest.mockReturnValue(mockReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'test.webm')
    expect(result).toBe('Hello world')
  })

  it('sends no prompt when transcriptionPrompt is empty', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'test.webm')

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).not.toContain('name="prompt"')
  })

  it('throws when ElevenLabs API key is empty', async () => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'elevenlabs', elevenlabsApiKey: '' })
    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'No ElevenLabs API key configured'
    )
  })

  it('calls ElevenLabs API with correct URL, headers, and body when provider is elevenlabs', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'elevenlabs',
      elevenlabsApiKey: 'xi-test-key',
      customVocabulary: 'git, GitHub, Docker'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'transcribed text' }))
    mockNetRequest.mockReturnValue(mockReq)

    const result = await transcribeAudio(Buffer.from('audio-data'), 'recording.webm')

    expect(result).toBe('transcribed text')
    expect(mockNetRequest).toHaveBeenCalledWith({
      method: 'POST',
      url: 'https://api.elevenlabs.io/v1/speech-to-text',
      redirect: 'manual'
    })
    expect(mockReq.setHeader).toHaveBeenCalledWith('xi-api-key', 'xi-test-key')

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).toContain('name="file"')
    expect(bodyStr).toContain('filename="recording.webm"')
    expect(bodyStr).toContain('name="model_id"')
    expect(bodyStr).toContain('scribe_v2')
    expect(bodyStr.match(/name="keyterms"/g)?.length).toBe(3)
    expect(bodyStr).toContain('git')
    expect(bodyStr).toContain('GitHub')
    expect(bodyStr).toContain('Docker')
  })

  it('throws on non-200 ElevenLabs response', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'elevenlabs',
      elevenlabsApiKey: 'xi-test-key',
      customVocabulary: ''
    })
    const mockReq = createMockNetRequest(403, '{"error":"forbidden"}')
    mockNetRequest.mockReturnValue(mockReq)

    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'ElevenLabs API error 403'
    )
  })

  it('throws on unparseable ElevenLabs JSON response', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'elevenlabs',
      elevenlabsApiKey: 'xi-test-key',
      customVocabulary: ''
    })
    const mockReq = createMockNetRequest(200, 'not-json-at-all')
    mockNetRequest.mockReturnValue(mockReq)

    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'Failed to parse transcription response'
    )
  })

  it('adds language_code to ElevenLabs body when language is not auto', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'elevenlabs',
      elevenlabsApiKey: 'xi-test-key',
      customVocabulary: 'foo, bar',
      transcriptionLanguage: 'pl'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'test.webm')

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).toContain('name="language_code"')
    expect(bodyStr).toContain('pl')
    // multiple comma-separated keyterms splitting
    expect(bodyStr.match(/name="keyterms"/g)?.length).toBe(2)
    expect(bodyStr).toContain('foo')
    expect(bodyStr).toContain('bar')
  })
})

// Regression test for the "Multipart Content-Disposition fields built from
// unsanitized filename/prompt/vocab strings" finding: `filename` arrives
// straight from the renderer over the `dictation:transcribe` IPC handler
// with no validation, and prompt/vocab-derived fields land in the same
// hand-built multipart body — a `"` or a raw CR/LF in any of them used to
// break out of the intended header/field and inject extra headers or
// multipart parts into the outbound request.
describe('multipart field sanitization (header/body injection fix)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('escapes a double-quote and strips CR/LF from filename so it cannot break out of the Content-Disposition header or inject extra parts', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    const maliciousFilename =
      'evil".webm"\r\nContent-Disposition: form-data; name="hacked"\r\n\r\ninjected-value\r\n--injected-boundary--'

    await transcribeAudio(Buffer.from('audio'), maliciousFilename)

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    // The raw CR/LF sequence must never survive into the body — that's what
    // would let an attacker-controlled filename open a new header/part.
    expect(bodyStr).not.toContain('\r\nContent-Disposition: form-data; name="hacked"')
    expect(bodyStr).not.toContain('name="hacked"')
    // The literal quote must be escaped, not passed through raw, so it can't
    // terminate the filename="..." attribute early.
    expect(bodyStr).toContain('evil\\".webm\\"')
  })

  it('strips CR/LF from a prompt built from vocabulary before it reaches the multipart body', async () => {
    mockLoadSettings.mockReturnValue({
      openaiApiKey: 'sk-test',
      transcriptionPrompt: 'ctx',
      customVocabulary: 'term\r\nContent-Disposition: form-data; name="hacked"\r\n\r\ninjected'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).not.toContain('\r\nContent-Disposition: form-data; name="hacked"')
  })
})

describe('selfhosted (directUrl) provider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses /inference endpoint for non-v1 base url and sends response_format/temperature', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080',
      whisperModel: 'ggml-base',
      transcriptionPrompt: 'ctx',
      customVocabulary: 'Kasztelan'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'local text' }))
    mockNetRequest.mockReturnValue(mockReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(result).toBe('local text')
    expect(mockNetRequest).toHaveBeenCalledWith({
      method: 'POST',
      url: 'http://localhost:8080/inference',
      redirect: 'manual'
    })

    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).toContain('name="response_format"')
    expect(bodyStr).toContain('json')
    expect(bodyStr).toContain('name="temperature"')
    // An own server may hold several models, and the vocabulary is for it too.
    expect(bodyStr).toContain('name="model"')
    expect(bodyStr).toMatch(/name="prompt"\r\n\r\nctx.*Kasztelan\r\n/)
    expect(bodyStr).not.toContain('Kubernetes') // a small model puts the built-in terms into Polish speech
    // no Authorization header since apiKey is ''
    expect(mockReq.setHeader).not.toHaveBeenCalledWith('Authorization', expect.anything())
  })

  // Real answers of whisper-server 1.9.1 with the tiny model.
  it.each([
    [' Utrorano spoty kamisie, biur, i omanamel plana, sały ty\ndzień. Potem widzieć na obiot.\n', 'Utrorano spoty kamisie, biur, i omanamel plana, sały tydzień. Potem widzieć na obiot.'],
    [' Please send it in voice to the customer today, before the\n office closes.\n Then call me back.\n', 'Please send it in voice to the customer today, before the office closes. Then call me back.'],
    [' [BLANK_AUDIO]\n', ''], [' [MUZYKA]\n', ''], [' (water running)\n', ''], [' >> [BLANK_AUDIO]\n', ''],
    [' Call me (today).\n', 'Call me (today).']
  ])('whisper.cpp answers %j', async (answer, text) => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'selfhosted', openaiBaseUrl: 'http://localhost:8080' })
    mockNetRequest.mockReturnValue(createMockNetRequest(200, JSON.stringify({ text: answer })))
    expect(await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)).toBe(text)
  })

  it.each(['', '/', '/audio/transcriptions'])('uses /audio/transcriptions endpoint when base url contains /v1, also with %j at the end', async (end) => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: `http://localhost:1234/v1${end}`
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'v1 text' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(mockNetRequest).toHaveBeenCalledWith({
      method: 'POST',
      url: 'http://localhost:1234/v1/audio/transcriptions',
      redirect: 'manual'
    })
  })

  it.each([
    ['ggml-base', 'whisper-1'], // left over from Whisperio's own server
    ['large-v3', 'large-v3'],
    ['ggml-whisper-base.bin', 'ggml-whisper-base.bin'], // typed: some servers name their models like this
    ['', 'whisper-1']
  ])('a /v1 server is asked for a model it can know: %j gives %j', async (whisperModel, sent) => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'selfhosted', openaiBaseUrl: 'http://localhost:1234/v1', whisperModel })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect((mockReq.write.mock.calls[0][0] as Buffer).toString()).toContain(`name="model"\r\n\r\n${sent}\r\n`)
  })

  it('adds language field to whisper body when language is not auto', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080',
      transcriptionLanguage: 'en'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString()
    expect(bodyStr).toContain('name="language"')
    expect(bodyStr).toContain('en')
  })

  it('reports selfhosted error on non-200 from self-hosted server', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080'
    })
    const mockReq = createMockNetRequest(500, 'boom')
    mockNetRequest.mockReturnValue(mockReq)

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)).rejects.toThrow(
      'Self-hosted API error 500'
    )
  })

  it('throws when self-hosted base url is missing', async () => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'selfhosted', openaiBaseUrl: '' })
    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)).rejects.toThrow(
      'No self-hosted server URL configured'
    )
  })

  it('adds Authorization Bearer header when sttApiKey is set for a private self-hosted server', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080',
      sttApiKey: 'priv-secret-key',
      sttApiKeyServer: 'http://localhost:8080'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(mockReq.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer priv-secret-key')
  })

  it('never sends the key of one own server to another', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080',
      sttApiKey: 'priv-secret-key',
      sttApiKeyServer: 'http://192.168.77.7:1234'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(mockReq.setHeader).not.toHaveBeenCalledWith('Authorization', expect.anything())
  })

  it('sends no Authorization header when sttApiKey is unset (unchanged default behavior)', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://localhost:8080',
      sttApiKey: ''
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(mockReq.setHeader).not.toHaveBeenCalledWith('Authorization', expect.anything())
  })

  it('rejects (and never calls net.request) a self-hosted URL that is http:// on a public host', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'http://example.com:8080',
      fallbackEnabled: false
    })

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)).rejects.toThrow(
      'must use https://'
    )
    expect(mockNetRequest).not.toHaveBeenCalled()
  })

  it('allows http:// self-hosted URLs on loopback/private hosts (127.x, 10.x, 192.168.x, .local)', async () => {
    for (const host of ['127.0.0.1:8080', '10.0.0.5:8080', '192.168.1.20:8080', 'mybox.local:8080']) {
      mockNetRequest.mockClear()
      mockLoadSettings.mockReturnValue({
        sttProvider: 'selfhosted',
        openaiBaseUrl: `http://${host}`
      })
      const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'ok' }))
      mockNetRequest.mockReturnValue(mockReq)

      const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
      expect(result).toBe('ok')
      expect(mockNetRequest).toHaveBeenCalledWith({ method: 'POST', url: `http://${host}/inference`, redirect: 'manual' })
    }
  })

  it('allows https:// self-hosted URLs on public hosts', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'selfhosted',
      openaiBaseUrl: 'https://my-private-whisper.example.com'
    })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'secure ok' }))
    mockNetRequest.mockReturnValue(mockReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)
    expect(result).toBe('secure ok')
  })
})

// STT+ (v1.5): Replicate-hosted Whisper provider. Unlike the other STT
// providers in this file (which go through electron's `net.request`),
// replicateTranscribe uses global `fetch` — mirroring llm/provider.ts's
// fetch-based providers — so these tests stub `fetch` instead of net.request.
describe('replicate provider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('throws when the Replicate API key is empty', async () => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'openai', providerChain: ['replicate'], replicateApiKey: '' })
    await expect(transcribeAudio(Buffer.from('audio'), 'test.webm')).rejects.toThrow(
      'No Replicate API key configured'
    )
  })

  it('posts to the model predictions URL with Prefer: wait, Bearer auth, and a base64 data URI', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: { transcription: 'hello from replicate' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio-bytes'), 'rec.webm')

    expect(result).toBe('hello from replicate')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.replicate.com/v1/models/openai/whisper/predictions')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer r8_test_key')
    expect(headers.Prefer).toBe('wait')
    const body = JSON.parse(init.body as string)
    const expectedDataUri = `data:audio/webm;base64,${Buffer.from('audio-bytes').toString('base64')}`
    expect(body.input.audio).toBe(expectedDataUri)
  })

  it('sends a WAV buffer as audio/wav to OpenAI', async () => {
    mockLoadSettings.mockReturnValue({ openaiApiKey: 'sk-test', transcriptionPrompt: '' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'hello' }))
    mockNetRequest.mockReturnValue(mockReq)
    await transcribeAudio(WAV_BUF, 'recording.wav')
    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString('latin1')
    expect(bodyStr).toContain('Content-Type: audio/wav')
    expect(bodyStr).not.toContain('Content-Type: audio/webm')
  })

  it('sends a WAV buffer as audio/wav to ElevenLabs', async () => {
    mockLoadSettings.mockReturnValue({ sttProvider: 'elevenlabs', elevenlabsApiKey: 'xi-test-key' })
    const mockReq = createMockNetRequest(200, JSON.stringify({ text: 'hello' }))
    mockNetRequest.mockReturnValue(mockReq)
    await transcribeAudio(WAV_BUF, 'recording.wav')
    const bodyStr = (mockReq.write.mock.calls[0][0] as Buffer).toString('latin1')
    expect(bodyStr).toContain('Content-Type: audio/wav')
    expect(bodyStr).not.toContain('Content-Type: audio/webm')
  })

  it('sends a WAV buffer as an audio/wav data URI to Replicate', async () => {
    mockLoadSettings.mockReturnValue({ providerChain: ['replicate'], replicateApiKey: 'r8_test_key', transcriptionPrompt: '', customVocabulary: '' })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: { transcription: 'x' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    await transcribeAudio(WAV_BUF, 'recording.wav')
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)
    expect(body.input.audio.startsWith('data:audio/wav;base64,')).toBe(true)
  })

  it('uses the user-configured sttReplicateModel instead of the default', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      sttReplicateModel: 'vaibhavs10/incredibly-fast-whisper',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: { text: 'fast whisper text' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('fast whisper text')
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toBe('https://api.replicate.com/v1/models/vaibhavs10/incredibly-fast-whisper/predictions')
  })

  it('parses a plain-string output shape', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: 'bare string transcript' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')
    expect(result).toBe('bare string transcript')
  })

  it('falls back to the next provider in the chain when Replicate errors', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate', 'openai'],
      replicateApiKey: 'r8_test_key',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'internal error'
    })
    vi.stubGlobal('fetch', fetchMock)
    const netReq = createMockNetRequest(200, JSON.stringify({ text: 'fallback openai text' }))
    mockNetRequest.mockReturnValue(netReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('fallback openai text')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
  })

  it('treats a non-succeeded status (e.g. still "processing") as a failure so the chain can fall back', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate', 'openai'],
      replicateApiKey: 'r8_test_key',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'processing', output: null })
    })
    vi.stubGlobal('fetch', fetchMock)
    const netReq = createMockNetRequest(200, JSON.stringify({ text: 'fallback text' }))
    mockNetRequest.mockReturnValue(netReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')
    expect(result).toBe('fallback text')
  })

  it('treats an unparseable response body as a failure', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'not-json'
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow(
      'Failed to parse Replicate response'
    )
  })

  it('fails soft (rejects) when the fetch call itself throws (e.g. network unreachable)', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow('network down')
  })

  it('aborts a hanging Replicate request at 55 s and says it timed out (not "This operation was aborted")', async () => {
    vi.useFakeTimers()
    try {
      mockLoadSettings.mockReturnValue({
        providerChain: ['replicate'],
        replicateApiKey: 'r8_test_key',
        transcriptionPrompt: '',
        customVocabulary: ''
      })
      let signal: AbortSignal | undefined
      const fetchMock = vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal as AbortSignal
        return new Promise((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')))
        })
      })
      vi.stubGlobal('fetch', fetchMock)

      const outcome = transcribeAudio(Buffer.from('audio'), 'rec.webm').then(
        () => 'resolved',
        (e: Error) => e.message
      )
      await vi.advanceTimersByTimeAsync(54_999)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(signal?.aborted).toBe(true)
      expect(await outcome).toBe('Replicate transcription request timed out after 55s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('throws a descriptive error when the response has no recognizable transcription shape', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: { segments: [] } })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow(
      'Replicate response did not contain a transcription'
    )
  })

  it('includes a language input field only when transcriptionLanguage is not auto', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['replicate'],
      replicateApiKey: 'r8_test_key',
      transcriptionLanguage: 'pl',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'succeeded', output: { transcription: 'ok' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.input.language).toBe('pl')
  })
})

describe('isProviderConfigured edges', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // REGRESSION: openaiBaseUrl does NOT configure the 'openai' provider. The
  // openai branch of transcribeWithProvider() hardcodes api.openai.com and
  // never reads that setting (it belongs to 'selfhosted'), so counting it as
  // "configured" kept a guaranteed-to-fail, keyless openai in the chain.
  it('does not treat openaiBaseUrl alone as a configured openai, but still surfaces the key error when it is the only provider', async () => {
    // Chain is ['openai'] and nothing in it is configured, so the "keep the
    // first provider to get a proper error" fallback still reports the real
    // problem: the missing API key.
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: '',
      openaiBaseUrl: 'http://localhost:9000',
      fallbackEnabled: false
    })
    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow(
      'No OpenAI API key configured'
    )
  })

  it('drops a keyless openai from the chain even when openaiBaseUrl is set', async () => {
    // Both providers fail here, so the surfaced error identifies which one the
    // chain actually STARTED with. Before the fix openaiBaseUrl made the
    // keyless openai count as configured, it burned the chain's first hop, and
    // the user got 'No OpenAI API key configured' instead of the real
    // ElevenLabs failure.
    mockLoadSettings.mockReturnValue({
      providerChain: ['openai', 'elevenlabs'],
      openaiApiKey: '',
      openaiBaseUrl: 'http://localhost:9000',
      elevenlabsApiKey: 'xi-test-key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    mockNetRequest.mockReturnValue(createMockNetRequest(400, '{"error":"boom"}'))

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow(
      'ElevenLabs API error 400'
    )
    // openai never reached the network either — the only call is ElevenLabs'.
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
    expect(mockNetRequest.mock.calls[0][0]).toMatchObject({
      url: 'https://api.elevenlabs.io/v1/speech-to-text'
    })
  })

  it('still treats an api key alone as a configured openai (no base url needed)', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['openai', 'elevenlabs'],
      openaiApiKey: 'sk-test',
      elevenlabsApiKey: 'xi-test-key',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    mockNetRequest.mockReturnValue(createMockNetRequest(200, JSON.stringify({ text: 'from openai' })))

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).resolves.toBe('from openai')
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
    expect(mockNetRequest.mock.calls[0][0]).toMatchObject({
      url: 'https://api.openai.com/v1/audio/transcriptions'
    })
  })

  it('still treats openaiBaseUrl alone as a configured SELFHOSTED provider', async () => {
    // Guard against over-correcting: openaiBaseUrl is the self-hosted server
    // URL, and 'selfhosted' must keep being configured by it with no api key.
    mockLoadSettings.mockReturnValue({
      providerChain: ['openai', 'selfhosted'],
      openaiApiKey: '',
      openaiBaseUrl: 'http://127.0.0.1:9000',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    mockNetRequest.mockReturnValue(createMockNetRequest(200, JSON.stringify({ text: 'from local' })))

    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm', null, LIVE_WAV)).resolves.toBe('from local')
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
    expect(mockNetRequest.mock.calls[0][0]).toMatchObject({
      url: 'http://127.0.0.1:9000/inference'
    })
  })

  it('uses providerChain when set, filtering unconfigured providers', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['elevenlabs', 'openai'],
      elevenlabsApiKey: '',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: ''
    })
    const successReq = createMockNetRequest(200, JSON.stringify({ text: 'chain result' }))
    mockNetRequest.mockReturnValue(successReq)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')
    // elevenlabs filtered out (no key), openai used
    expect(result).toBe('chain result')
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
  })

  it('falls back to first provider in chain when none configured to surface descriptive error', async () => {
    mockLoadSettings.mockReturnValue({
      providerChain: ['elevenlabs'],
      elevenlabsApiKey: ''
    })
    await expect(transcribeAudio(Buffer.from('audio'), 'rec.webm')).rejects.toThrow(
      'No ElevenLabs API key configured'
    )
  })
})

// AI cleanup (v1.4 Work Item A) is now wired through the LLMProvider
// abstraction (llm/provider.ts, via global `fetch`) instead of an inline
// `net.request` call — see postprocess.test.ts for the cleanup logic itself
// (guard rails, prompt modes, abort handling). These tests cover only the
// wiring in transcribeAudio(): when cleanup runs at all, how the provider is
// selected from settings, and the dictation-cycle abort behavior.
describe('AI cleanup wiring (transcribeAudio)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('cleans up the transcript through the configured LLM provider when cleanupAuto is on', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git, GitHub',
      cleanupAuto: true,
      cleanupMode: 'full',
      aiProvider: 'openai'
    })
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'i use get hub' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'I use GitHub' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('I use GitHub')
    // The STT call still goes through net.request; cleanup goes through fetch
    // (LLMProvider) — never a second net.request call (invariant: zero inline
    // fetch to an LLM in feature code).
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
    const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
    expect(completionCall).toBeDefined()
    const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
    expect(JSON.stringify(body)).toContain('git, GitHub')
    expect(body).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'none' })
    expect(body).not.toHaveProperty('temperature') // it thinks less instead, see llm-provider.test.ts
  })

  it('does not run cleanup when cleanupAuto is unset (legacy aiPostProcessing alone no longer triggers it)', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git',
      aiPostProcessing: true // real loadSettings() would have migrated this; the mock here does not
    })
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('raw text')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not run cleanup when cleanupAuto is true but cleanupEnabled is false (on-demand-only gate has no bearing on auto)', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git, GitHub',
      cleanupEnabled: false,
      cleanupAuto: true,
      cleanupMode: 'full',
      aiProvider: 'openai'
    })
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'i use get hub' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'I use GitHub' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    // cleanupAuto alone drives the auto path — cleanupEnabled (on-demand
    // availability) has no bearing on it.
    expect(result).toBe('I use GitHub')
    expect(fetchMock).toHaveBeenCalled()
  })

  it('skips cleanup when cleanupMode is "off" even though cleanupAuto is true', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git',
      cleanupAuto: true,
      cleanupMode: 'off',
      aiProvider: 'openai'
    })
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('raw text')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('falls back to the raw transcript, without throwing, when no LLM provider is reachable (offline)', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git',
      cleanupAuto: true,
      cleanupMode: 'full',
      aiProvider: 'openai'
    })
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)
    // Every reachability check (configured provider + local fallback) fails —
    // simulates being fully offline. selectProvider must resolve to null and
    // cleanupTranscription must fall back to raw rather than reject.
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('raw text')
  })

  it('cleans up through the Replicate LLM provider when aiProvider is "replicate" (buildCleanupCandidates includes it, selectProvider picks it)', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: '',
      cleanupAuto: true,
      cleanupMode: 'full',
      aiProvider: 'replicate',
      replicateApiKey: 'r8_test_key'
    })
    // Kept close in length to the cleaned output below — cleanupTranscription's
    // hallucination guard (postprocess.ts) falls back to raw when the cleaned
    // text is much longer than the raw input.
    const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'i use get hub' }))
    mockNetRequest.mockReturnValueOnce(transcribeReq)

    // Same shape whether this is the availability GET (only `.ok` is read) or
    // the completion POST (only `.json()` is read) — see the equivalent
    // single-shared-mock pattern in the cleanupOnDemand tests below.
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ output: 'I use GitHub' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await transcribeAudio(Buffer.from('audio'), 'rec.webm')

    expect(result).toBe('I use GitHub')
    // STT still goes through net.request; cleanup goes through fetch, and
    // specifically to Replicate's predictions endpoint (not OpenAI/Anthropic's),
    // confirming selectProvider() resolved the 'replicate' candidate that
    // buildCleanupCandidates() only adds when replicateApiKey is set.
    expect(mockNetRequest).toHaveBeenCalledTimes(1)
    const predictionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/predictions'))
    expect(predictionCall).toBeDefined()
    const [url, init] = predictionCall as [string, RequestInit]
    expect(url).toBe('https://api.replicate.com/v1/models/meta/meta-llama-3-8b-instruct/predictions')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer r8_test_key')
  })

  it('aborts a still-pending cleanup call when a new dictation cycle starts', async () => {
    mockLoadSettings.mockReturnValue({
      sttProvider: 'openai',
      openaiApiKey: 'sk-test',
      transcriptionPrompt: '',
      customVocabulary: 'git',
      cleanupAuto: true,
      cleanupMode: 'full',
      aiProvider: 'openai'
    })
    mockNetRequest
      .mockReturnValueOnce(createMockNetRequest(200, JSON.stringify({ text: 'first raw' })))
      .mockReturnValueOnce(createMockNetRequest(200, JSON.stringify({ text: 'second raw' })))

    let firstSignal: AbortSignal | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const isCompletion = init?.method === 'POST'
      if (isCompletion && !firstSignal) {
        // First dictation's cleanup call — hang until aborted by the second
        // dictation cycle starting, mirroring a slow/never-returning LLM call.
        firstSignal = init?.signal as AbortSignal
        return new Promise((_resolve, reject) => {
          firstSignal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      }
      if (isCompletion) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: 'second cleaned' } }] })
        })
      }
      // available() reachability check (GET)
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    })
    vi.stubGlobal('fetch', fetchMock)

    const firstPromise = transcribeAudio(Buffer.from('a1'), 'a1.webm')
    await vi.waitFor(() => {
      expect(firstSignal).toBeDefined()
    })

    const secondPromise = transcribeAudio(Buffer.from('a2'), 'a2.webm')
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise])

    expect(firstSignal?.aborted).toBe(true)
    // The aborted call falls back to its own raw transcript (fail-soft) —
    // the dictation session-id check (hotkeyManager.ts) is what actually
    // drops it from being pasted, not this promise rejecting.
    expect(firstResult).toBe('first raw')
    expect(secondResult).toBe('second cleaned')
  })

  // Context-aware tone (v1.5 Work Item B): transcribeAudio() never captures
  // context itself — it only resolves settings.contextAwareTone + whatever
  // DictationContext the CALLER (main/index.ts) hands it into the cleanup
  // prompt's tone slot. These tests exercise that resolution directly via the
  // 3rd argument, without needing to mock active-win/context.ts at all.
  describe('context-aware tone (applyCleanup wiring)', () => {
    it('resolves the matching tone profile from a passed-in context and injects it', async () => {
      mockLoadSettings.mockReturnValue({
        sttProvider: 'openai',
        openaiApiKey: 'sk-test',
        transcriptionPrompt: '',
        customVocabulary: '',
        cleanupAuto: true,
        cleanupMode: 'full',
        aiProvider: 'openai',
        contextAwareTone: true,
        toneMap: { slack: 'casual' }
      })
      const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
      mockNetRequest.mockReturnValueOnce(transcribeReq)
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'yo, cleaned' } }] })
      })
      vi.stubGlobal('fetch', fetchMock)

      await transcribeAudio(Buffer.from('audio'), 'rec.webm', { processName: 'Slack', windowTitle: '#general' })

      const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
      const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
      expect(JSON.stringify(body)).toContain('relaxed register')
    })

    it('never injects a tone when contextAwareTone is off, even with a matching context', async () => {
      mockLoadSettings.mockReturnValue({
        sttProvider: 'openai',
        openaiApiKey: 'sk-test',
        transcriptionPrompt: '',
        customVocabulary: '',
        cleanupAuto: true,
        cleanupMode: 'full',
        aiProvider: 'openai',
        contextAwareTone: false,
        toneMap: { slack: 'casual' }
      })
      const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
      mockNetRequest.mockReturnValueOnce(transcribeReq)
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'Cleaned.' } }] })
      })
      vi.stubGlobal('fetch', fetchMock)

      await transcribeAudio(Buffer.from('audio'), 'rec.webm', { processName: 'Slack', windowTitle: '#general' })

      const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
      const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
      expect(JSON.stringify(body)).toContain('Tone profile: (none)')
    })

    it('defaults context to null (no tone) when the 3rd argument is omitted — existing callers keep working unchanged', async () => {
      mockLoadSettings.mockReturnValue({
        sttProvider: 'openai',
        openaiApiKey: 'sk-test',
        transcriptionPrompt: '',
        customVocabulary: '',
        cleanupAuto: true,
        cleanupMode: 'full',
        aiProvider: 'openai',
        contextAwareTone: true,
        toneMap: { slack: 'casual' }
      })
      const transcribeReq = createMockNetRequest(200, JSON.stringify({ text: 'raw text' }))
      mockNetRequest.mockReturnValueOnce(transcribeReq)
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'Cleaned.' } }] })
      })
      vi.stubGlobal('fetch', fetchMock)

      await transcribeAudio(Buffer.from('audio'), 'rec.webm')

      const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
      const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
      // No context passed -> resolveToneProfile(null, ...) -> 'neutral', not "(none)".
      expect(JSON.stringify(body)).toContain('balanced, plain register')
    })
  })
})

// ROUGH-FIRST UX (v1.4 PR2): on-demand cleanup for an already-saved recording
// (RecordingsPanel's "Clean up" action), independent of the dictation-cycle
// abort wiring covered above.
describe('cleanupOnDemand', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const templates = [
    { id: 'email', name: 'Email', prompt: 'Reformat as an email.' },
    { id: 'notes', name: 'Notes', prompt: 'Reformat as bullet notes.' }
  ]

  it('applies a template by id and reports cleanedWith as the template name', async () => {
    mockLoadSettings.mockReturnValue({
      cleanupEnabled: true,
      openaiApiKey: 'sk-test',
      aiProvider: 'openai',
      cleanupTemplates: templates
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Dear team, ...' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { templateId: 'email' })

    expect(result).toEqual({ text: 'Dear team, ...', ok: true, cleanedWith: 'Email' })
    const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
    const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
    expect(JSON.stringify(body)).toContain('Reformat as an email.')
  })

  it('a custom instruction takes priority over templateId/mode', async () => {
    mockLoadSettings.mockReturnValue({
      cleanupEnabled: true,
      openaiApiKey: 'sk-test',
      aiProvider: 'openai',
      cleanupTemplates: templates
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Summarized text' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', {
      templateId: 'email',
      customInstruction: 'Summarize in one sentence'
    })

    expect(result).toEqual({ text: 'Summarized text', ok: true, cleanedWith: 'Custom instruction' })
    const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
    const body = JSON.parse((completionCall as [string, RequestInit])[1].body as string)
    expect(JSON.stringify(body)).toContain('Summarize in one sentence')
  })

  it('falls back to raw with cleanedWith "unknown template" for a stale/unknown templateId', async () => {
    mockLoadSettings.mockReturnValue({ cleanupEnabled: true, openaiApiKey: 'sk-test', aiProvider: 'openai', cleanupTemplates: templates })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { templateId: 'does-not-exist' })

    expect(result).toEqual({ text: 'raw transcript', ok: false, cleanedWith: 'unknown template' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('defaults to mode "full" when no mode/template/instruction is given', async () => {
    mockLoadSettings.mockReturnValue({ cleanupEnabled: true, openaiApiKey: 'sk-test', aiProvider: 'openai', cleanupTemplates: [] })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Cleaned.' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', {})

    expect(result).toEqual({ text: 'Cleaned.', ok: true, cleanedWith: 'full' })
  })

  it('treats mode "off" as "full" for an explicit on-demand request (never a no-op)', async () => {
    mockLoadSettings.mockReturnValue({ cleanupEnabled: true, openaiApiKey: 'sk-test', aiProvider: 'openai', cleanupTemplates: [] })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Cleaned.' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { mode: 'off' })

    expect(result).toEqual({ text: 'Cleaned.', ok: true, cleanedWith: 'full' })
  })

  it('fails soft (ok: false, raw kept) when no provider is reachable', async () => {
    mockLoadSettings.mockReturnValue({ cleanupEnabled: true, openaiApiKey: 'sk-test', aiProvider: 'openai', cleanupTemplates: [] })
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { mode: 'full' })

    expect(result).toEqual({ text: 'raw transcript', ok: false, cleanedWith: 'full' })
  })

  it('on-demand cleanup calls Replicate (not silently falling back to local) when aiProvider is "replicate"', async () => {
    mockLoadSettings.mockReturnValue({
      cleanupEnabled: true,
      aiProvider: 'replicate',
      replicateApiKey: 'r8_test_key',
      cleanupTemplates: []
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ output: 'Cleaned via Replicate.' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('this is the raw transcript text', { mode: 'full' })

    expect(result).toEqual({ text: 'Cleaned via Replicate.', ok: true, cleanedWith: 'full' })
    const predictionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/predictions'))
    expect(predictionCall).toBeDefined()
    expect((predictionCall as [string])[0]).toBe(
      'https://api.replicate.com/v1/models/meta/meta-llama-3-8b-instruct/predictions'
    )
  })

  // Desktop parity fix: "Enable AI cleanup" (settings.cleanupEnabled) must
  // actually gate the on-demand "Clean up" action end-to-end, not just the
  // renderer's button visibility — a defensive guard here means a stale
  // renderer, a future caller, or a race between toggling the setting off
  // and an in-flight IPC call can never still reach an LLM provider.
  it('returns the disabled-guard result (never touching a provider) when settings.cleanupEnabled is false', async () => {
    mockLoadSettings.mockReturnValue({
      cleanupEnabled: false,
      openaiApiKey: 'sk-test',
      aiProvider: 'openai',
      cleanupTemplates: templates
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { mode: 'full' })

    expect(result).toEqual({ text: 'raw transcript', ok: false, cleanedWith: 'cleanup disabled' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('the disabled guard takes priority over a template/custom instruction too — nothing bypasses it', async () => {
    mockLoadSettings.mockReturnValue({
      cleanupEnabled: false,
      openaiApiKey: 'sk-test',
      aiProvider: 'openai',
      cleanupTemplates: templates
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await cleanupOnDemand('raw transcript', { templateId: 'email' })

    expect(result).toEqual({ text: 'raw transcript', ok: false, cleanedWith: 'cleanup disabled' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// Regression test for the "LLM provider 30s availability cache is defeated
// by per-call provider re-instantiation" finding: buildCleanupCandidates()
// used to construct brand-new LLMProvider instances on every call, so the
// AvailabilityCache each provider carries (llm/provider.ts) was always
// empty — every dictation/cleanup paid a fresh live reachability check.
describe('buildCleanupCandidates caching (availability-cache defeat fix)', () => {
  beforeEach(() => {
    __resetCleanupCandidatesCacheForTests()
  })

  // Minimal AppSettings stub — buildCleanupCandidates only reads a handful
  // of fields; the rest are irrelevant to candidate construction.
  function settingsStub(overrides: Partial<AppSettings>): AppSettings {
    return { openaiApiKey: '', aiProvider: 'openai', ...overrides } as AppSettings
  }

  it('returns the SAME provider instances across calls with unchanged settings, so their AvailabilityCache persists', () => {
    const settings = settingsStub({ openaiApiKey: 'sk-test' })

    const first = buildCleanupCandidates(settings)
    const second = buildCleanupCandidates(settings)

    // Old (buggy) behavior constructed a brand-new array/instances every
    // call, which meant a brand-new (empty) AvailabilityCache every call too.
    expect(second).toBe(first)
    expect(second[0]).toBe(first[0])
  })

  it('rebuilds fresh provider instances when a relevant setting (e.g. the API key) actually changes', () => {
    const first = buildCleanupCandidates(settingsStub({ openaiApiKey: 'sk-old' }))
    const second = buildCleanupCandidates(settingsStub({ openaiApiKey: 'sk-new' }))

    expect(second).not.toBe(first)
    expect(second[0]).not.toBe(first[0])
  })

  it('reuses a provider\'s cached available() result across two buildCleanupCandidates() calls instead of re-checking every time', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    const settings = settingsStub({ openaiApiKey: 'sk-test' })

    const candidatesA = buildCleanupCandidates(settings)
    await candidatesA[0].available()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Simulates a second dictation/cleanup call re-deriving candidates from
    // (unchanged) settings, as transcribeAudio()/cleanupOnDemand() do on
    // every invocation.
    const candidatesB = buildCleanupCandidates(settings)
    await candidatesB[0].available()

    // Still 1: the cache lives on the (now-reused) provider instance and the
    // 30s window hasn't elapsed, so no second reachability check fired.
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.unstubAllGlobals()
  })
})

// COMMAND mode (v1.7 — dictation/hotkeyManager.ts's 'command' DictationState):
// rewriteClipboardForCommand() is the entrypoint hotkeyManager.ts calls with
// the clipboard's current text + the spoken instruction. It reuses the exact
// same LLM candidate chain as transcript cleanup (buildCleanupCandidates +
// selectProvider), so these tests mirror the "AI cleanup wiring" tests above.
describe('rewriteClipboardForCommand', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('throws NotConfiguredError (never fabricates a rewrite) when no LLM provider is reachable', async () => {
    // aiProvider: 'local' with no local model server running is the one
    // buildCleanupCandidates/selectProvider combination that can actually
    // resolve to a null provider: the selected candidate IS the local
    // fallback, so once its own availability check fails there is nothing
    // left to fall back to (unlike aiProvider: 'openai'/etc, where the
    // always-present local candidate is itself the fallback).
    mockLoadSettings.mockReturnValue({
      aiProvider: 'local'
    })
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(rewriteClipboardForCommand('Dear team,', 'make this more formal')).rejects.toThrow(
      NotConfiguredError
    )
  })

  it('says that a key is missing instead of asking OpenAI without one', async () => {
    mockLoadSettings.mockReturnValue({ aiProvider: 'openai' })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    await expect(rewriteClipboardForCommand('Dear team,', 'shorter')).rejects.toThrow('Command mode needs an AI provider')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/chat/completions'))).toEqual([])
  })

  it('rewrites the clipboard text (not the spoken instruction) through the configured LLM provider', async () => {
    mockLoadSettings.mockReturnValue({
      aiProvider: 'openai',
      openaiApiKey: 'sk-test'
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Dear team, we will ship tomorrow.' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await rewriteClipboardForCommand('Dear team, we ship tomorrow.', 'make this more formal')

    expect(result).toEqual({ text: 'Dear team, we will ship tomorrow.', ok: true })
    // llm/prompts.ts's buildCommandMessages puts the spoken instruction AND
    // the clipboard text into the user message (system carries the fixed
    // "apply the instruction, change nothing else" discipline) — assert both
    // made it into the actual completion request body (as opposed to the
    // availability GET to /v1/models that selectProvider also fires).
    const completionCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/chat/completions'))
    expect(completionCall).toBeDefined()
    const [, init] = completionCall as [string, RequestInit]
    const body = JSON.parse(init.body as string) as { messages: { role: string; content: string }[] }
    const userContent = body.messages.find((m) => m.role === 'user')?.content
    expect(userContent).toContain('make this more formal')
    expect(userContent).toContain('Dear team, we ship tomorrow.')
    expect(body.messages.find((m) => m.role === 'system')?.content).toContain("Apply the user's instruction")
  })

  it('resolves ok: false (never throws) when the configured provider call itself fails — command mode still avoids pasting a fabricated result', async () => {
    mockLoadSettings.mockReturnValue({
      aiProvider: 'openai',
      openaiApiKey: 'sk-test'
    })
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    const result = await rewriteClipboardForCommand('some clipboard text', 'make this more formal')

    expect(result).toEqual({ text: 'some clipboard text', ok: false })
  })
})
