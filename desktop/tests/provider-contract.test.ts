import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// Stand-ins for the providers that accept only what their documentation describes, and refuse the rest as the real ones
// may do. Field lists: the official SDKs (openai 7.83.0, @anthropic-ai/sdk 1.25.0, @mistralai/mistralai 4.4.0, assemblyai
// 4.45.0) and the documentation, read on 2027-01-01. Nothing here goes to the network.

const mockLoadSettings = vi.fn()
vi.mock('../src/main/settingsManager', () => ({
  loadSettings: () => mockLoadSettings(),
  getActiveVocabulary: (s: { customVocabulary?: string }) => s.customVocabulary?.trim() || ''
}))

interface Call { url: string; headers: Record<string, string>; json?: Record<string, unknown>; fields?: Record<string, string[]> }
interface Answer { status: number; body: string }
const silence = 'silence'
type Reply = Answer | typeof silence

const calls: Call[] = []
/** What the provider says to a request that is right; the n-th such request gets the n-th answer, then the last. */
let replies: Reply[] = []
let accepted = 0
const problems: string[] = []

const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) })

const DAY = 86_400_000
const STT_FIELDS: Record<string, string[]> = {
  'gpt-transcribe': ['file', 'model', 'prompt', 'keywords[]', 'languages[]', 'response_format', 'stream', 'temperature', 'include[]', 'chunking_strategy'],
  'gpt-4o-transcribe': ['file', 'model', 'prompt', 'language', 'response_format', 'stream', 'temperature', 'include[]', 'chunking_strategy'],
  'gpt-4o-transcribe-diarize': ['file', 'model', 'language', 'response_format', 'stream', 'temperature', 'chunking_strategy', 'known_speaker_names[]', 'known_speaker_references[]']
}
const GONE: Record<string, number> = {
  'gpt-4o-mini': Date.UTC(2027, 0, 14), 'gpt-4o': Date.UTC(2027, 0, 14), 'gpt-4.1': Date.UTC(2027, 0, 14),
  'gpt-4o-transcribe': Date.UTC(2027, 1, 26), 'gpt-4o-transcribe-diarize': Date.UTC(2027, 1, 26)
}
const CLAUDE = ['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus-4-8']

/** Null when the request is right. */
function check(call: Call): Answer | null {
  const { url, headers, json: body, fields } = call
  const bad = (what: string, status = 400, code = 'unknown_parameter'): Answer => {
    problems.push(`${url}: ${what}`)
    return json(status, { error: { message: what, code } })
  }
  const gone = (model: string): boolean => Date.now() >= (GONE[model] ?? Infinity)
  const noModel = (model: string): Answer => bad(`model ${model}`, 404, 'model_not_found')

  if (url === 'https://api.openai.com/v1/audio/transcriptions') {
    if (headers.authorization !== 'Bearer sk-openai') return bad('key', 401)
    const model = fields!.model[0]
    if (!STT_FIELDS[model] || gone(model)) return noModel(model)
    const extra = Object.keys(fields!).filter((f) => !STT_FIELDS[model].includes(f))
    if (extra.length) return bad(`unknown ${extra}`)
    if (model.endsWith('diarize')) {
      if (fields!.response_format?.[0] !== 'diarized_json') return bad('response_format')
      if (fields!.chunking_strategy?.[0] !== 'auto') return bad('chunking_strategy is required')
    }
    return null
  }
  if (url === 'https://api.openai.com/v1/chat/completions') {
    if (headers.authorization !== 'Bearer sk-openai') return bad('key', 401)
    const model = String(body!.model)
    if (model !== 'gpt-6-luna') return noModel(model)
    const extra = Object.keys(body!).filter((f) => !['model', 'messages', 'reasoning_effort', 'max_completion_tokens', 'temperature'].includes(f))
    if (extra.length) return bad(`unknown ${extra}`)
    if (!['none', 'low', 'medium', 'high', 'xhigh', 'max', undefined].includes(body!.reasoning_effort as string)) return bad('reasoning_effort')
    if ('temperature' in body! && body!.reasoning_effort !== 'none') return bad('temperature')
    return null
  }
  if (url === 'https://api.anthropic.com/v1/messages') {
    if (headers['x-api-key'] !== 'sk-claude' || headers['anthropic-version'] !== '2023-06-01') return bad('headers', 401)
    const model = String(body!.model)
    if (!CLAUDE.includes(model)) return noModel(model)
    const extra = Object.keys(body!).filter((f) => !['model', 'max_tokens', 'messages', 'system', 'output_config', 'temperature'].includes(f))
    if (extra.length) return bad(`unknown ${extra}`)
    const old = model === 'claude-haiku-4-5'
    if (old ? 'output_config' in body! : 'temperature' in body!) return bad('sampling or effort')
    if (!old && (body!.output_config as { effort: string }).effort !== 'low') return bad('effort')
    if (!(Number(body!.max_tokens) > 0 && Number(body!.max_tokens) <= 64_000)) return bad('max_tokens')
    return null
  }
  if (url === 'https://api.mistral.ai/v1/audio/transcriptions') {
    if (headers.authorization !== 'Bearer sk-mistral') return bad('key', 401)
    if (fields!.model[0] !== 'voxtral-mini-transcribe-3') return noModel(fields!.model[0])
    const extra = Object.keys(fields!).filter((f) => !['file', 'model', 'language', 'languages', 'temperature', 'stream', 'diarize', 'context_bias', 'timestamp_granularities'].includes(f))
    return extra.length ? bad(`unknown ${extra}`, 422) : null
  }
  if (url === 'https://api.assemblyai.com/v2/transcript') {
    if (headers.authorization !== 'sk-assembly') return bad('key', 401)
    const extra = Object.keys(body!).filter((f) => !['audio_url', 'speech_models', 'language_detection', 'language_code', 'speaker_labels'].includes(f))
    if (extra.length) return bad(`unknown ${extra}`)
    if (!Array.isArray(body!.speech_models) || (body!.speech_models as string[]).some((m) => !['assemblyai-stt-3-7', 'universal-2'].includes(m))) return bad('speech_models')
    if ('language_detection' in body! === 'language_code' in body!) return bad('one of language_code and language_detection')
    return null
  }
  return bad('unexpected address', 500)
}

function answer(call: Call): Reply {
  calls.push(call)
  const refusal = check(call)
  if (refusal) return refusal
  const reply = replies[Math.min(accepted, replies.length - 1)]
  accepted++
  return reply
}

function parseMultipart(body: Buffer, contentType: string): Record<string, string[]> {
  const boundary = /boundary=(.+)$/.exec(contentType)![1]
  const fields: Record<string, string[]> = {}
  const parts = body.toString('latin1').split(`--${boundary}`)
  expect(parts[0]).toBe('')
  expect(parts.at(-1)).toBe('--\r\n')
  for (const part of parts.slice(1, -1)) {
    const at = part.indexOf('\r\n\r\n')
    const name = /name="([^"]+)"/.exec(part.slice(0, at))![1]
    ;(fields[name] ??= []).push(part.slice(at + 4, -2))
  }
  return fields
}

vi.mock('electron', () => ({
  net: {
    request: ({ url }: { url: string }) => {
      const on: Record<string, (x?: unknown) => void> = {}
      const headers: Record<string, string> = {}
      let body = Buffer.alloc(0)
      const req = {
        setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v },
        on: (event: string, h: (x?: unknown) => void) => { on[event] = h; return req },
        write: (b: Buffer) => { body = b },
        abort: () => {},
        end: () => queueMicrotask(() => {
          const reply = answer({ url, headers, fields: parseMultipart(body, headers['content-type']) })
          if (reply === silence) return
          const heard: Record<string, (x?: unknown) => void> = {}
          on.response({ statusCode: reply.status, on: (e: string, h: (x?: unknown) => void) => { heard[e] = h } })
          heard.data(Buffer.from(reply.body))
          heard.end()
        })
      }
      return req
    }
  },
  Notification: class { static isSupported = (): boolean => false },
  BrowserWindow: { getAllWindows: () => [] },
  app: { isPackaged: true, getPath: () => '/nonexistent' }
}))

const response = (a: Answer): Response => new Response(a.body, { status: a.status })
const fetchStub = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
  if (init.method === 'GET' && url.endsWith('/v1/models')) return response(json(new URL(url).hostname === '127.0.0.1' ? 503 : 200, {}))
  if (url === 'https://api.assemblyai.com/v2/upload') return response(json(200, { upload_url: 'https://cdn.test/a' }))
  if (url === 'https://api.assemblyai.com/v2/transcript/job') return response(json(200, { status: 'completed', text: 'dzień dobry', utterances: [{ speaker: 'A', text: 'dzień dobry', start: 0, end: 900 }] }))
  const reply = answer({ url, headers, json: JSON.parse(String(init.body)) as Record<string, unknown> })
  if (reply === silence) {
    return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
  }
  return response(reply)
}

const recordSTT = vi.fn()
vi.mock('../src/main/usageTracker', async (original) => ({
  ...(await original<object>()), recordSTT: (o: unknown) => recordSTT(o), recordLLM: () => {}
}))

import { transcribeAudio, transcribeConversation, cleanupOnDemand, rewriteClipboardForCommand, __resetCleanupCandidatesCacheForTests } from '../src/main/transcribe'

const audio = Buffer.from('audio')
const keys = { openaiApiKey: 'sk-openai', anthropicApiKey: 'sk-claude', mistralApiKey: 'sk-mistral', assemblyaiApiKey: 'sk-assembly' }
const settings = (over: object): void => {
  mockLoadSettings.mockReturnValue({
    ...keys, providerChain: ['openai'], aiProvider: 'openai', aiModel: '', aiBaseUrl: '', transcriptionPrompt: '', transcriptionLanguage: 'pl',
    customVocabulary: 'Whisperio', cleanupEnabled: true, cleanupAuto: false, cleanupMode: 'full', cleanupTemplates: [], ...over
  })
}
const hosts = (): string[] => [...new Set(calls.map((c) => new URL(c.url).hostname))]

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 13, 12) })
  vi.stubGlobal('fetch', fetchStub)
  __resetCleanupCandidatesCacheForTests()
  calls.length = 0
  problems.length = 0
  accepted = 0
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Lets every timer of the app run out. */
async function settled<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {})
  await vi.advanceTimersByTimeAsync(16 * 60_000) // a conversation gets 15 minutes
  return p
}

const text = json(200, { text: 'dzień dobry' })
const FAILURES: [string, Reply, number][] = [
  ['400 about a field', json(400, { error: { code: 'invalid_value', param: 'prompt' } }), 400],
  ['400 about the model', json(400, { error: { code: 'model_not_found' } }), 400],
  ['404 about the model', json(404, { error: { code: 'model_not_found' } }), 404],
  ['401', json(401, {}), 401],
  ['429', json(429, {}), 429],
  ['500', json(500, {}), 500],
  ['an answer cut in half', { status: 200, body: '{"text":"dzień' }, 200],
  ['silence', silence, 0]
]

describe('dictation', () => {
  it.each([['openai', 'pl'], ['openai', 'auto'], ['mistral', 'pl'], ['mistral', 'auto'], ['assemblyai', 'pl'], ['assemblyai', 'auto']])('%s (%s) gets a request it accepts', async (id, transcriptionLanguage) => {
    settings({ providerChain: [id], transcriptionLanguage })
    replies = [id === 'assemblyai' ? json(200, { id: 'job' }) : text]
    expect(await settled(transcribeAudio(audio, 'a.webm'))).toBe('dzień dobry')
    expect(hosts()).toHaveLength(1)
    // Mistral does not describe `prompt`; if it refuses it, the words are sent again without.
    expect(problems).toEqual(id === 'mistral' ? ['https://api.mistral.ai/v1/audio/transcriptions: unknown prompt'] : [])
  })

  it.each(['openai', 'mistral', 'assemblyai'].flatMap((id) => FAILURES.map(([name, reply, status]) => [id, name, reply, status] as const)))('%s: %s ends in an error, with at most one repeat and no other provider', async (id, _name, reply, status) => {
    settings({ providerChain: [id], customVocabulary: id === 'mistral' ? '' : 'Whisperio' })
    replies = [reply]
    await expect(settled(transcribeAudio(audio, 'a.webm'))).rejects.toThrow()
    // A busy provider is asked once more; AssemblyAI only while the audio is being uploaded.
    const again = id === 'openai' ? [400, 404, 429, 500] : id === 'mistral' ? [429, 500] : []
    expect(calls).toHaveLength(again.includes(status) ? 2 : 1)
    expect(hosts()).toHaveLength(1)
  })

  it.each([
    ['13 January', Date.UTC(2027, 0, 13), 2], ['15 January', Date.UTC(2027, 0, 15), 2],
    ['25 February', Date.UTC(2027, 1, 25), 2], ['27 February', Date.UTC(2027, 1, 27), 1]
  ])('on %s the old model is tried only as long as it exists', async (_day, now, requests) => {
    vi.setSystemTime(now + DAY / 2)
    settings({ openaiApiKey: 'sk-openai' })
    replies = [json(400, {}), text]
    const said = settled(transcribeAudio(audio, 'a.webm'))
    if (requests === 2) expect(await said).toBe('dzień dobry')
    else await expect(said).rejects.toThrow('OpenAI API error 400')
    expect(calls.map((c) => c.fields!.model[0])).toEqual(['gpt-transcribe', 'gpt-4o-transcribe'].slice(0, requests))
    // The cost is counted for the model that did the work.
    if (requests === 2) expect(recordSTT).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-4o-transcribe' }))
    expect(problems).toEqual([])
  })
})

describe('conversation', () => {
  it.each(['openai', 'assemblyai'])('%s gets a request it accepts', async (id) => {
    settings({ providerChain: [id] })
    replies = [id === 'openai' ? json(200, { text: 'x', segments: [{ speaker: 'A', text: 'dzień dobry', start: 0, end: 1 }] }) : json(200, { id: 'job' })]
    expect((await settled(transcribeConversation(audio, 'a.webm'))).segments).toHaveLength(1)
    expect(problems).toEqual([])
  })

  it.each([['25 February', Date.UTC(2027, 1, 25, 12), false], ['27 February', Date.UTC(2027, 1, 27, 12), true]])('OpenAI on %s', async (_day, now, gone) => {
    vi.setSystemTime(now)
    settings({})
    replies = [json(200, { text: 'x', segments: [] })]
    const said = settled(transcribeConversation(audio, 'a.webm'))
    if (gone) await expect(said).rejects.toThrow('can tell speakers apart. Turn on ElevenLabs')
    else expect((await said).text).toBe('x')
    expect(calls).toHaveLength(1)
    expect(hosts()).toEqual(['api.openai.com'])
  })

  it.each([['before', Date.UTC(2027, 1, 25, 12), 'OpenAI API error 400'], ['after', Date.UTC(2027, 1, 26), 'can tell speakers apart']])('a bare 400 %s the last day says what it means then', async (_when, now, message) => {
    vi.setSystemTime(now)
    settings({})
    replies = [json(400, {})]
    GONE['gpt-4o-transcribe-diarize'] = Infinity // the answer does not name the model
    try {
      await expect(settled(transcribeConversation(audio, 'a.webm'))).rejects.toThrow(message)
    } finally {
      GONE['gpt-4o-transcribe-diarize'] = Date.UTC(2027, 1, 26)
    }
  })

  it.each(['openai', 'assemblyai'].flatMap((id) => FAILURES.map(([name, reply, status]) => [id, name, reply, status] as const)))('%s: %s is an error, and goes to nobody else', async (id, _name, reply, status) => {
    settings({ providerChain: [id, id === 'openai' ? 'assemblyai' : 'openai'] })
    replies = [reply]
    await expect(settled(transcribeConversation(audio, 'a.webm'))).rejects.toThrow()
    expect(calls).toHaveLength(id === 'openai' && (status === 429 || status === 500) ? 2 : 1)
    expect(hosts()).toHaveLength(1)
  })
})

const RAW = 'yyy dzień dobry wszystkim'
const chat = (content: string | null, finish_reason = 'stop', refusal: string | null = null): Answer => json(200, { choices: [{ message: { role: 'assistant', content, refusal }, finish_reason }] })
const claude = (content: string, stop_reason = 'end_turn'): Answer => json(200, { content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: content }], stop_reason })
const HALF = 'Dzień dobry wszy'
const ERRORS = FAILURES.map(([name, reply]) => [name, reply] as const)
const AI: [string, string, Answer, (readonly [string, Reply])[]][] = [
  ['openai', '', chat('Dzień dobry wszystkim.'), [
    ...ERRORS, ['400 about reasoning_effort', json(400, { error: { param: 'reasoning_effort', code: 'unsupported_value' } })],
    ['cut by the token limit', chat(HALF, 'length')], ['filtered', chat(HALF, 'content_filter')],
    ['refused', chat(null, 'stop', 'No.')], ['refused, with text', chat('I cannot do it.', 'stop', 'No.')], ['empty', chat('')]
  ]],
  ...['', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus-4-8'].map((model): [string, string, Answer, (readonly [string, Reply])[]] => ['anthropic', model, claude('Dzień dobry wszystkim.'), [
    ...ERRORS, ['cut by the token limit', claude(HALF, 'max_tokens')], ['cut by the context window', claude(HALF, 'model_context_window_exceeded')],
    ['refused', claude(HALF, 'refusal')], ['paused', claude(HALF, 'pause_turn')], ['empty', claude('')]
  ]])
]

describe.each(AI)('AI text: %s %s', (aiProvider, aiModel, good, bad) => {
  beforeEach(() => settings({ aiProvider, aiModel }))

  it('the request is accepted, and only the chosen provider gets the text', async () => {
    replies = [good]
    expect(await settled(cleanupOnDemand(RAW, {}))).toMatchObject({ text: 'Dzień dobry wszystkim.', ok: true })
    expect(await settled(rewriteClipboardForCommand(RAW, 'popraw'))).toEqual({ text: 'Dzień dobry wszystkim.', ok: true })
    expect(problems).toEqual([])
    expect(calls).toHaveLength(2)
    expect(hosts()).toEqual([aiProvider === 'openai' ? 'api.openai.com' : 'api.anthropic.com'])
  })

  it.each(bad)('%s: the text stays as it was', async (name, reply) => {
    replies = [reply]
    expect(await settled(cleanupOnDemand(RAW, {}))).toMatchObject({ text: RAW, ok: false })
    const first = calls.length
    expect(first).toBe(name === '400 about reasoning_effort' ? 2 : 1)
    expect(await settled(rewriteClipboardForCommand(RAW, 'popraw'))).toMatchObject({ text: RAW, ok: false })
    expect(calls).toHaveLength(2 * first)
    expect(hosts()).toHaveLength(1)
  })

  it.each(bad)('%s, right after dictation: the spoken words are pasted', async (_name, reply) => {
    settings({ aiProvider, aiModel, cleanupAuto: true })
    replies = [json(200, { text: RAW }), reply]
    expect(await settled(transcribeAudio(audio, 'a.webm'))).toBe(RAW)
  })
})
