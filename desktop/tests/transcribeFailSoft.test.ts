import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { scriptedNetRequest } from './helpers/scriptedNetRequest'

// Error-path / fail-soft coverage for src/main/transcribe.ts that the
// happy-path-oriented transcribe.test.ts / transcribeConversation.test.ts
// can't reach with their always-200 net mock:
//   - the 45s timeout, request/response 'error' events and blocked redirects
//     of the OpenAI, ElevenLabs and both diarized (conversation) clients
//   - missing-key errors for groq/deepgram/assemblyai/mistral and their
//     "configured" checks in the provider chain
//   - fallback-chain bookkeeping (first error kept, non-Error rejections)
//   - selfhosted: a failed on-demand local-server start must not block
//   - Replicate: transport rejections, dev-only body logging, prompt field
//   - transcribeConversation: settings read failing before the call

let settings: Record<string, unknown> = {}
const mockGetEffectiveSettings = vi.fn(() => settings)
vi.mock('../src/main/secure/keyAccessor', () => ({
  getEffectiveSettings: () => mockGetEffectiveSettings()
}))

vi.mock('../src/main/settingsManager', () => ({
  getActiveVocabulary: (s: { customVocabulary?: string }) => s.customVocabulary?.trim() || ''
}))

const mockRecordError = vi.fn()
const mockNotifyFailure = vi.fn()
vi.mock('../src/main/errorHandler', () => ({
  recordTranscriptionError: (...a: unknown[]) => mockRecordError(...a),
  describeTranscriptionError: (e: Error, provider: string) => ({ provider, message: e.message }),
  notifyTranscriptionFailure: (...a: unknown[]) => mockNotifyFailure(...a)
}))

const mockEnsureServer = vi.fn()
vi.mock('../src/main/localServer', () => ({
  getServerStatus: () => ({ port: 8178 }),
  ensureManagedServerForUrl: (...a: unknown[]) => mockEnsureServer(...a)
}))

const mockRecordSTT = vi.fn()
let audioSeconds = 0
vi.mock('../src/main/usageTracker', () => ({
  recordSTT: (...a: unknown[]) => mockRecordSTT(...a),
  estimateAudioSeconds: () => audioSeconds
}))

vi.mock('../src/main/recordingStore', () => ({
  getRecording: vi.fn(),
  updateRecording: vi.fn()
}))

// The fetch/net-based sub-clients have their own test files; here we only
// care how transcribe.ts wires them in (arguments, defaults, rejections).
const mockGroq = vi.fn()
const mockMistral = vi.fn()
const mockDeepgram = vi.fn()
const mockDeepgramDiarized = vi.fn()
const mockAssembly = vi.fn()
const mockAssemblyDiarized = vi.fn()
vi.mock('../src/main/llm/groq', () => ({ groqTranscribe: (...a: unknown[]) => mockGroq(...a) }))
vi.mock('../src/main/llm/mistral', () => ({ mistralTranscribe: (...a: unknown[]) => mockMistral(...a) }))
vi.mock('../src/main/llm/deepgram', () => ({
  deepgramTranscribe: (...a: unknown[]) => mockDeepgram(...a),
  deepgramTranscribeDiarized: (...a: unknown[]) => mockDeepgramDiarized(...a)
}))
vi.mock('../src/main/llm/assembly', () => ({
  assemblyAITranscribe: (...a: unknown[]) => mockAssembly(...a),
  assemblyAITranscribeDiarized: (...a: unknown[]) => mockAssemblyDiarized(...a)
}))

const mockNetRequest = vi.fn()
const appState = { packaged: false }
vi.mock('electron', () => ({
  net: { request: (...a: unknown[]) => mockNetRequest(...a) },
  app: {
    get isPackaged() {
      return appState.packaged
    }
  },
  Notification: class {
    static isSupported = () => false
    show = vi.fn()
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

import { onTranscriptionActivity } from '../src/main/dictation/watchdog'
import {
  transcribeAudio,
  transcribeConversation,
  buildCleanupCandidates,
  __resetCleanupCandidatesCacheForTests
} from '../src/main/transcribe'

const WAV_BUF = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVEfmt ')])
const AUDIO = Buffer.from('webm-audio')

beforeEach(() => {
  vi.clearAllMocks()
  __resetCleanupCandidatesCacheForTests()
  appState.packaged = false
  audioSeconds = 0
  settings = {}
  mockGetEffectiveSettings.mockImplementation(() => settings)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Net-based clients: timeout / error / redirect / settle-once
// ---------------------------------------------------------------------------

interface NetClientCase {
  name: string
  provider: string
  label: string
  setup: () => void
  run: () => Promise<unknown>
  /** How long it may take. Nobody waits in front of a conversation, and an hour of audio needs its time. */
  seconds: number
}

const NET_CLIENTS: NetClientCase[] = [
  {
    name: 'OpenAI STT (whisperTranscribe)',
    provider: 'openai',
    label: 'OpenAI',
    setup: () => (settings = { providerChain: ['openai'], openaiApiKey: 'sk' }),
    run: () => transcribeAudio(AUDIO, 'a.webm'),
    seconds: 45
  },
  {
    name: 'ElevenLabs STT',
    provider: 'elevenlabs',
    label: 'ElevenLabs',
    setup: () => (settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el' }),
    run: () => transcribeAudio(AUDIO, 'a.webm'),
    seconds: 45
  },
  {
    name: 'ElevenLabs diarized (conversation)',
    provider: 'elevenlabs',
    label: 'ElevenLabs',
    setup: () => (settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el' }),
    run: () => transcribeConversation(AUDIO, 'a.webm'),
    seconds: 900
  },
  {
    name: 'OpenAI diarized (conversation)',
    provider: 'openai',
    label: 'OpenAI',
    setup: () => (settings = { providerChain: ['openai'], openaiApiKey: 'sk' }),
    run: () => transcribeConversation(AUDIO, 'a.webm'),
    seconds: 900
  }
]

describe.each(NET_CLIENTS)('$name fail-soft paths', ({ provider, label, setup, run, seconds }) => {
  beforeEach(setup)

  it('times out in the end, aborts the request and records the error', async () => {
    vi.useFakeTimers()
    const req = scriptedNetRequest()
    mockNetRequest.mockReturnValue(req)

    const p = run()
    const assertion = expect(p).rejects.toThrow(`${label} transcription request timed out after ${seconds}s`)
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
    expect(req.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(req.abort).toHaveBeenCalledTimes(1)
    expect(mockRecordError).toHaveBeenCalledWith(expect.any(Error), provider)
    expect(mockNotifyFailure).toHaveBeenCalledTimes(1)
  })

  it('rejects with the network error on a request-level error (offline)', async () => {
    const netErr = new Error('net::ERR_INTERNET_DISCONNECTED')
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.emitRequest('error', netErr)))

    await expect(run()).rejects.toBe(netErr)
    expect(mockRecordError).toHaveBeenCalledWith(netErr, provider)
  })

  it('rejects with the stream error on a response-level error', async () => {
    const streamErr = new Error('ECONNRESET')
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.response(200).emit('error', streamErr)))

    await expect(run()).rejects.toBe(streamErr)
    expect(mockRecordError).toHaveBeenCalledWith(streamErr, provider)
  })

  it('refuses a cross-host redirect (would leak key + audio) and aborts', async () => {
    const req = scriptedNetRequest((c) => c.emitRequest('redirect', 302, 'POST', 'https://attacker.example/x'))
    mockNetRequest.mockReturnValue(req)

    await expect(run()).rejects.toThrow(/Blocked redirect/)
    expect(req.abort).toHaveBeenCalled()
    expect(req.followRedirect).not.toHaveBeenCalled()
  })

  it('refuses an https -> http downgrade redirect', async () => {
    const req = scriptedNetRequest((c) => c.emitRequest('redirect', 301, 'POST', 'http://api.example.com/x'))
    mockNetRequest.mockReturnValue(req)
    await expect(run()).rejects.toThrow(/Blocked redirect/)
  })

  it('keeps the first outcome when a late error follows an HTTP error', async () => {
    mockNetRequest.mockReturnValue(
      scriptedNetRequest((c) => {
        c.respond(503, 'unavailable')
        c.emitRequest('error', new Error('late'))
      })
    )
    await expect(run()).rejects.toThrow(`${label} API error 503`)
  })

  it('rejects a 200 whose body is not JSON', async () => {
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.respond(200, '<html>oops</html>')))
    await expect(run()).rejects.toThrow('Failed to parse transcription response (HTTP 200)')
  })

  it('does not log the error body in packaged builds', async () => {
    appState.packaged = true
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.respond(401, 'secret-body')))
    await expect(run()).rejects.toThrow(`${label} API error 401`)
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe('diarized response shape fallbacks', () => {
  it('ElevenLabs: defaults a missing word type to "word" and builds segments', async () => {
    settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el' }
    mockNetRequest.mockReturnValue(
      scriptedNetRequest((c) =>
        c.respond(
          200,
          JSON.stringify({ text: 'ignored', words: [{ text: 'Hello', start: 0, end: 1, speaker_id: 'speaker_0' }] })
        )
      )
    )
    const r = await transcribeConversation(AUDIO, 'a.webm')
    expect(r.segments.length).toBe(1)
    expect(r.text).toContain('Hello')
  })

  it('ElevenLabs: falls back to data.text when no words are returned', async () => {
    settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el' }
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.respond(200, JSON.stringify({ text: 'flat text' }))))
    await expect(transcribeConversation(AUDIO, 'a.webm')).resolves.toEqual({ segments: [], text: 'flat text' })
  })

  it('ElevenLabs: resolves empty text when neither words nor text are present', async () => {
    settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el' }
    mockNetRequest.mockReturnValue(scriptedNetRequest((c) => c.respond(200, '{}')))
    await expect(transcribeConversation(AUDIO, 'a.webm')).resolves.toEqual({ segments: [], text: '' })
  })

  it('OpenAI: falls back to data.text / empty string without segments', async () => {
    settings = { providerChain: ['openai'], openaiApiKey: 'sk' }
    mockNetRequest.mockReturnValueOnce(scriptedNetRequest((c) => c.respond(200, JSON.stringify({ text: 'flat' }))))
    await expect(transcribeConversation(AUDIO, 'a.webm')).resolves.toEqual({ segments: [], text: 'flat' })

    mockNetRequest.mockReturnValueOnce(scriptedNetRequest((c) => c.respond(200, '{}')))
    await expect(transcribeConversation(AUDIO, 'a.webm')).resolves.toEqual({ segments: [], text: '' })
  })

  it('sends language_code / language only when not auto', async () => {
    settings = { providerChain: ['elevenlabs'], elevenlabsApiKey: 'el', transcriptionLanguage: 'pl', customVocabulary: 'Kubernetes, , Vitest' }
    const req = scriptedNetRequest((c) => c.respond(200, '{}'))
    mockNetRequest.mockReturnValue(req)
    await transcribeConversation(AUDIO, 'a.webm')
    const body = (req.write.mock.calls[0][0] as Buffer).toString()
    expect(body).toContain('name="language_code"')
    expect(body.match(/name="keyterms"/g)?.length).toBe(2)

    settings = { providerChain: ['openai'], openaiApiKey: 'sk', transcriptionLanguage: 'de' }
    const req2 = scriptedNetRequest((c) => c.respond(200, '{}'))
    mockNetRequest.mockReturnValue(req2)
    await transcribeConversation(AUDIO, 'a.webm')
    expect((req2.write.mock.calls[0][0] as Buffer).toString()).toContain('name="language"')
  })
})

describe('transcribeConversation wiring', () => {
  it('still transcribes and labels the toast "unknown" if the first settings read throws', async () => {
    mockGetEffectiveSettings
      .mockImplementationOnce(() => {
        throw new Error('keystore locked')
      })
      .mockImplementation(() => ({}))
    await expect(transcribeConversation(AUDIO, 'a.webm')).rejects.toThrow(/No OpenAI API key/)
    expect(mockNotifyFailure).toHaveBeenCalledWith([expect.objectContaining({ provider: 'unknown' })], true)
  })

  it('wraps a non-Error rejection for the failure toast and rethrows it unchanged', async () => {
    settings = { providerChain: ['deepgram'], deepgramApiKey: 'dg' }
    mockDeepgramDiarized.mockRejectedValue('plain string failure')
    await expect(transcribeConversation(AUDIO, 'a.webm')).rejects.toBe('plain string failure')
    expect(mockNotifyFailure).toHaveBeenCalledWith([
      { provider: 'deepgram', message: 'plain string failure' }
    ], true)
  })

  it('passes default model/lang to Deepgram and AssemblyAI diarized clients', async () => {
    settings = { providerChain: ['deepgram'], deepgramApiKey: 'dg', sttDeepgramModel: '  ' }
    mockDeepgramDiarized.mockResolvedValue({ segments: [], text: 'd' })
    await transcribeConversation(AUDIO, 'a.webm')
    expect(mockDeepgramDiarized).toHaveBeenCalledWith('dg', AUDIO, '', 'auto')

    settings = { providerChain: ['assemblyai'], assemblyaiApiKey: 'aa', sttAssemblyaiModel: 'best', transcriptionLanguage: 'fr' }
    mockAssemblyDiarized.mockResolvedValue({ segments: [], text: 'a' })
    await transcribeConversation(AUDIO, 'a.webm')
    expect(mockAssemblyDiarized).toHaveBeenCalledWith('aa', AUDIO, 'best', 'fr')
  })
})

// ---------------------------------------------------------------------------
// Provider chain: missing keys, configured checks, fallback bookkeeping
// ---------------------------------------------------------------------------

describe('transcribeAudio missing-key errors (descriptive first-hop error)', () => {
  it.each([
    ['groq', 'No Groq API key configured'],
    ['deepgram', 'No Deepgram API key configured'],
    ['assemblyai', 'No AssemblyAI API key configured'],
    ['mistral', 'No Mistral API key configured'],
    ['elevenlabs', 'No ElevenLabs API key configured'],
    ['replicate', 'No Replicate API key configured'],
    ['selfhosted', 'No self-hosted server URL configured']
  ])('%s without credentials throws "%s" and records it', async (provider, message) => {
    settings = { providerChain: [provider] }
    // selfhosted needs WAV to even be attempted
    await expect(transcribeAudio(WAV_BUF, 'a.wav')).rejects.toThrow(message)
    expect(mockRecordError).toHaveBeenCalledWith(expect.any(Error), provider)
    expect(mockNotifyFailure).toHaveBeenCalledTimes(1)
  })
})

describe('transcribeAudio provider wiring', () => {
  it('groq: passes trimmed model, vocab prompt and language', async () => {
    settings = {
      providerChain: ['groq'],
      groqApiKey: 'gsk',
      sttGroqModel: ' whisper-large-v3 ',
      transcriptionPrompt: 'P',
      customVocabulary: 'Vitest',
      transcriptionLanguage: 'en'
    }
    mockGroq.mockResolvedValue('groq text')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('groq text')
    const [key, , fname, prompt, model, lang] = mockGroq.mock.calls[0]
    expect([key, fname, model, lang]).toEqual(['gsk', 'a.webm', 'whisper-large-v3', 'en'])
    expect(prompt).toContain('Vitest')
    expect(mockRecordSTT).toHaveBeenCalledWith(expect.objectContaining({ provider: 'groq', isLocal: false }))
  })

  it('mistral / deepgram / assemblyai: default empty model and auto language', async () => {
    settings = { providerChain: ['mistral'], mistralApiKey: 'mk' }
    mockMistral.mockResolvedValue('m')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('m')
    expect(mockMistral).toHaveBeenCalledWith('mk', AUDIO, 'a.webm', '', '', 'auto', 45_000)

    settings = { providerChain: ['deepgram'], deepgramApiKey: 'dg' }
    mockDeepgram.mockResolvedValue('d')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('d')
    expect(mockDeepgram).toHaveBeenCalledWith('dg', AUDIO, '', 'auto', 45_000)

    settings = { providerChain: ['assemblyai'], assemblyaiApiKey: 'aa', sttAssemblyaiModel: 'nano' }
    mockAssembly.mockResolvedValue('a')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('a')
    expect(mockAssembly).toHaveBeenCalledWith('aa', AUDIO, 'nano', 'auto', undefined, 45_000)
  })

  it('skips unconfigured providers and goes straight to the configured one', async () => {
    settings = { providerChain: ['groq', 'deepgram', 'assemblyai', 'mistral'], mistralApiKey: 'mk' }
    mockMistral.mockResolvedValue('only mistral')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('only mistral')
    expect(mockGroq).not.toHaveBeenCalled()
    expect(mockDeepgram).not.toHaveBeenCalled()
    expect(mockAssembly).not.toHaveBeenCalled()
  })

  it('falls through on failure and warns that the primary failed', async () => {
    settings = { providerChain: ['groq', 'deepgram'], groqApiKey: 'g', deepgramApiKey: 'd' }
    mockGroq.mockRejectedValue(new Error('Groq API error 500'))
    mockDeepgram.mockResolvedValue('from deepgram')
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('from deepgram')
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/failed \(Groq API error 500\).*succeeded/))
    expect(mockNotifyFailure).not.toHaveBeenCalled()
  })

  it('wraps non-Error rejections and rethrows the FIRST error when the whole chain fails', async () => {
    settings = { providerChain: ['groq', 'mistral'], groqApiKey: 'g', mistralApiKey: 'm' }
    mockGroq.mockRejectedValue('groq exploded')
    mockMistral.mockRejectedValue(new Error('mistral down'))
    await expect(transcribeAudio(AUDIO, 'a.webm')).rejects.toThrow('groq exploded')
    expect(mockNotifyFailure).toHaveBeenCalledWith([
      { provider: 'groq', message: 'groq exploded' },
      { provider: 'mistral', message: 'mistral down' }
    ], undefined)
  })

  it('selfhosted: a failing on-demand local-server start does not block the request', async () => {
    settings = { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:8178' }
    mockEnsureServer.mockRejectedValue(new Error('binary missing'))
    const req = scriptedNetRequest((c) => c.respond(200, JSON.stringify({ text: 'local ok' })))
    mockNetRequest.mockReturnValue(req)

    await expect(transcribeAudio(AUDIO, 'a.webm', null, { buffer: WAV_BUF, filename: 'a.wav' })).resolves.toBe(
      'local ok'
    )
    expect(mockNetRequest).toHaveBeenCalledWith(expect.objectContaining({ url: 'http://127.0.0.1:8178/inference' }))
    expect(console.warn).toHaveBeenCalledWith('[Whisperio] Could not ensure local whisper server:', expect.any(Error))
    expect(mockRecordSTT).toHaveBeenCalledWith(expect.objectContaining({ isLocal: true }))
  })

  it('selfhosted: no warning in packaged builds when the server start fails', async () => {
    appState.packaged = true
    settings = { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:8178', sttApiKey: ' tok ', sttApiKeyServer: 'http://127.0.0.1:8178' }
    mockEnsureServer.mockRejectedValue(new Error('binary missing'))
    const req = scriptedNetRequest((c) => c.respond(200, JSON.stringify({ text: 'x' })))
    mockNetRequest.mockReturnValue(req)
    await transcribeAudio(WAV_BUF, 'a.wav')
    expect(console.warn).not.toHaveBeenCalled()
    expect(req.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer tok')
  })
})

// ---------------------------------------------------------------------------
// Replicate (fetch-based)
// ---------------------------------------------------------------------------

describe('replicate STT fail-soft paths', () => {
  beforeEach(() => {
    settings = { providerChain: ['replicate'], replicateApiKey: 'r8', transcriptionPrompt: 'Names: Ada' }
  })

  it('sends initial_prompt when a prompt is configured', async () => {
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ status: 'succeeded', output: 'hi' }), { status: 200 }))
    await expect(transcribeAudio(AUDIO, 'a.webm')).resolves.toBe('hi')
    const body = JSON.parse(mockFetch.mock.calls[0][1].body as string)
    expect(body.input.initial_prompt).toBe('Names: Ada')
  })

  it('wraps a non-Error fetch rejection and records it', async () => {
    mockFetch.mockRejectedValue('socket hang up')
    await expect(transcribeAudio(AUDIO, 'a.webm')).rejects.toThrow('socket hang up')
    expect(mockRecordError).toHaveBeenCalledWith(expect.any(Error), 'replicate')
  })

  it('logs the error body only in dev builds', async () => {
    mockFetch.mockResolvedValue(new Response('dev-body', { status: 400 }))
    await expect(transcribeAudio(AUDIO, 'a.webm')).rejects.toThrow('Replicate API error 400')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('dev-body'))

    vi.mocked(console.error).mockClear()
    appState.packaged = true
    mockFetch.mockResolvedValue(new Response('prod-body', { status: 400 }))
    await expect(transcribeAudio(AUDIO, 'a.webm')).rejects.toThrow('Replicate API error 400')
    expect(console.error).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// buildCleanupCandidates branch edges
// ---------------------------------------------------------------------------

describe('buildCleanupCandidates edges', () => {
  it('uses an explicit local aiBaseUrl when aiProvider is local', () => {
    const c = buildCleanupCandidates({ aiProvider: 'local', aiBaseUrl: 'http://127.0.0.1:9999' } as never)
    expect(c.map((p) => p.id)).toEqual(['local'])
  })

  it('adds an openai candidate for aiProvider=openai even without a key', () => {
    const c = buildCleanupCandidates({ aiProvider: 'openai' } as never)
    expect(c.map((p) => p.id)).toEqual(['openai', 'local'])
  })

  it('skips (fail-soft) a candidate whose base URL is insecure instead of throwing', () => {
    const c = buildCleanupCandidates({
      openaiApiKey: 'sk',
      aiBaseUrl: 'http://public.example.com',
      aiServerKeyServer: 'http://public.example.com'
    } as never)
    expect(c.map((p) => p.id)).not.toContain('openai')
    expect(console.warn).toHaveBeenCalledWith('[Whisperio] Skipping LLM cleanup provider:', expect.any(String))
  })
})

describe('a slow server of the user\'s own', () => {
  beforeEach(() => { settings = { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:9000/v1' } })

  it('a long dictation gets more time, and the watchdog hears that it is still running', async () => {
    vi.useFakeTimers()
    audioSeconds = 60
    const heard = vi.fn()
    const stop = onTranscriptionActivity(heard)
    const req = scriptedNetRequest()
    mockNetRequest.mockReturnValue(req)
    const p = transcribeAudio(AUDIO, 'a.webm', null, { buffer: WAV_BUF, filename: 'audio.wav' }, { fromDictation: true })
    const assertion = expect(p).rejects.toThrow('timed out after 165s')
    heard.mockClear()
    await vi.advanceTimersByTimeAsync(55_000)
    expect(heard).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(109_000)
    expect(req.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
    heard.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(heard).not.toHaveBeenCalled()
    stop()
  })

  it('does not keep the person waiting for minutes when another provider comes after it', async () => {
    vi.useFakeTimers()
    audioSeconds = 600
    settings = { ...settings, providerChain: ['selfhosted', 'groq'], groqApiKey: 'g' }
    mockNetRequest.mockReturnValue(scriptedNetRequest())
    mockGroq.mockResolvedValue('from groq')
    const p = transcribeAudio(AUDIO, 'a.webm', null, { buffer: WAV_BUF, filename: 'audio.wav' }, { fromDictation: true })
    await vi.advanceTimersByTimeAsync(119_000)
    expect(mockGroq).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await p).toBe('from groq')
  })

  it.each([['Re-transcribe', {}, 15 * 60], ['a live dictation', { fromDictation: true }, 45]])('%s waits as long as it should', async (_n, options, seconds) => {
    vi.useFakeTimers()
    const req = scriptedNetRequest()
    mockNetRequest.mockReturnValue(req)
    const p = transcribeAudio(AUDIO, 'a.webm', null, { buffer: WAV_BUF, filename: 'audio.wav' }, options)
    const assertion = expect(p).rejects.toThrow(`timed out after ${seconds}s`)
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 100)
    expect(req.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    await assertion
    expect(req.abort).toHaveBeenCalledTimes(1)
  })
})

describe('how long a dictation may take in the cloud', () => {
  const MINUTE = 60 * 13_000
  const limit = (): unknown => mockGroq.mock.calls.at(-1)!.at(-1)
  beforeEach(() => {
    settings = { providerChain: ['groq'], groqApiKey: 'g' }
    mockGroq.mockResolvedValue('text')
  })

  it('a short one 45 seconds, a long one a second more for every second, up to five minutes', async () => {
    await transcribeAudio(AUDIO, 'a.webm', null, null, { fromDictation: true })
    expect(limit()).toBe(45_000)
    await transcribeAudio(Buffer.alloc(2 * MINUTE), 'a.webm', null, null, { fromDictation: true })
    expect(limit()).toBe(165_000)
    await transcribeAudio(Buffer.alloc(20 * MINUTE), 'a.webm', null, null, { fromDictation: true })
    expect(limit()).toBe(300_000)
    await transcribeAudio(Buffer.alloc(10 * MINUTE), 'a.webm')
    expect(limit()).toBe(645_000) // "Transcribe again": nobody waits in front of it
  })

  it('leaves time for the next provider', async () => {
    settings = { providerChain: ['groq', 'mistral'], groqApiKey: 'g', mistralApiKey: 'm' }
    await transcribeAudio(Buffer.alloc(20 * MINUTE), 'a.webm', null, null, { fromDictation: true })
    expect(limit()).toBe(120_000)
  })

  it('tells the watchdog that it is still waiting, and stops with the answer', async () => {
    vi.useFakeTimers()
    const signs = vi.fn()
    const off = onTranscriptionActivity(signs)
    let answer = (_: string): void => {}
    mockGroq.mockReturnValue(new Promise<string>((resolve) => { answer = resolve }))
    const running = transcribeAudio(Buffer.alloc(5 * MINUTE), 'a.webm', null, null, { fromDictation: true })
    await vi.advanceTimersByTimeAsync(1)
    const before = signs.mock.calls.length
    await vi.advanceTimersByTimeAsync(100_000)
    expect(signs.mock.calls.length - before).toBe(5)
    answer('text')
    await running
    const after = signs.mock.calls.length
    await vi.advanceTimersByTimeAsync(100_000)
    expect(signs.mock.calls.length).toBe(after)
    off()
  })
})

describe('a dictation too big for OpenAI', () => {
  const BIG = Buffer.alloc(27_000_000)
  beforeEach(() => { settings = { providerChain: ['openai'], openaiApiKey: 'o' } })

  it('says so before anything is sent, and where the recording is', async () => {
    await expect(transcribeAudio(BIG, 'a.webm', null, null, { fromDictation: true, kept: 'bar' })).rejects.toThrow('This recording has 26 MB, and OpenAI takes at most 25 MB')
    expect(mockNetRequest).not.toHaveBeenCalled()
    expect(mockNotifyFailure).toHaveBeenCalledWith([expect.anything()], 'bar')
  })

  it('goes to the next provider', async () => {
    settings = { providerChain: ['openai', 'groq'], openaiApiKey: 'o', groqApiKey: 'g' }
    mockGroq.mockResolvedValue('text')
    await expect(transcribeAudio(BIG, 'a.webm')).resolves.toBe('text')
    expect(mockNetRequest).not.toHaveBeenCalled()
  })
})

describe('a file of the user that is too big for a provider', () => {
  const file = (bytes: number): Promise<string> => transcribeAudio(Buffer.alloc(bytes), 'a.webm', null, null, { ofTheUser: true })

  it('OpenAI: 25 MB with the request, so a file of 25 MB is told the reason and not "25 MB is more than 25 MB"', async () => {
    settings = { providerChain: ['openai'], openaiApiKey: 'o' }
    await expect(file(25 * 1024 * 1024)).rejects.toThrow('a little too large: OpenAI takes at most 25 MB together with the request')
    expect(mockNetRequest).not.toHaveBeenCalled()
  })

  it('Groq: the same, and the next provider gets it', async () => {
    settings = { providerChain: ['groq'], groqApiKey: 'g' }
    await expect(file(26_000_001)).rejects.toThrow(/too large for Groq.*at most 25 MB.*Cut it into parts, or choose another provider/)
    expect(mockGroq).not.toHaveBeenCalled()
    mockGroq.mockResolvedValue('text')
    await expect(file(26_000_000)).resolves.toBe('text')
  })

  it('Replicate: 10 MB, and a dictation is not touched by that', async () => {
    settings = { providerChain: ['replicate', 'groq'], replicateApiKey: 'r', groqApiKey: 'g' }
    mockGroq.mockResolvedValue('text')
    await expect(file(10_000_001)).resolves.toBe('text')
    settings = { providerChain: ['replicate'], replicateApiKey: 'r' }
    await expect(file(10_000_001)).rejects.toThrow(/too large for Replicate, which takes at most 10 MB\./)
    await expect(transcribeAudio(Buffer.alloc(10_000_001), 'a.webm')).rejects.not.toThrow(/too large/)
  })
})
