import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The text of a day goes to one recipient, after the user has read its name and said yes. */
const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>, notes: [] as Record<string, unknown>[], saved: [] as unknown[], keep: true,
  filled: null as Map<string, string> | null, sent: [] as { host: string; body: string }[], answer: 'You planned the report.'
}))
vi.mock('../src/main/settingsManager', () => ({
  loadSettings: () => h.settings,
  saveSettings: (s: object) => Object.assign(h.settings, s),
  getActiveVocabulary: () => ''
}))
vi.mock('../src/main/recordingStore', () => ({
  getRecordings: () => h.notes,
  getRecording: () => null,
  getDigests: () => ({}),
  updateRecording: async () => null,
  fillCategories: async (found: Map<string, string>) => { h.filled = found; return found.size },
  saveDigest: async (day: string, d: object) => { if (h.keep) h.saved.push({ day, ...d }); return h.keep }
}))
vi.mock('../src/main/localServer', () => ({ getServerStatus: () => ({ port: 8178 }) }))
vi.mock('../src/main/usageTracker', () => ({ recordLLM: vi.fn() }))
vi.mock('active-win', () => ({ default: vi.fn() }))
vi.mock('electron', () => ({
  Notification: class { static isSupported = (): boolean => false },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  app: { isPackaged: true, getPath: () => '.' }
}))
vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
  const u = new URL(String(url))
  if (init?.method === 'POST') h.sent.push({ host: u.host, body: String(init.body) })
  if (u.host === '127.0.0.1:8178') throw new Error('refused')
  return new Response(JSON.stringify({ data: [], choices: [{ message: { content: h.answer } }] }))
})

import { __forgetQuestionsForTests, readSorting, sortDay, summarizeDay } from '../src/main/daySummary'
import { aiRecipient } from '../src/shared/aiServer'
import { writeTemplate } from '../src/main/templateWriter'
import { __resetCleanupCandidatesCacheForTests } from '../src/main/cleanup'

const DAY = '2027-01-02'
const at = (day: number, hour: number): number => new Date(2027, 0, day, hour, 5).getTime()
const note = (id: string, timestamp: number, transcription: string, over = {}): Record<string, unknown> =>
  ({ id, timestamp, duration: 5, status: 'completed', provider: 'openai', transcription, ...over })

beforeEach(() => {
  __resetCleanupCandidatesCacheForTests()
  __forgetQuestionsForTests()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  Object.assign(h, { sent: [], saved: [], filled: null, keep: true, answer: 'You planned the report.' })
  h.settings = { cleanupEnabled: true, aiProvider: 'openai', openaiApiKey: 'sk', summaryRecipient: '', customCategories: [{ id: 'mine', label: 'Shopping' }] }
  // Newest first, as the store gives them.
  h.notes = [note('c', at(3, 9), 'another day'), note('b', at(2, 14), 'second note'), note('x', at(2, 12), '', { status: 'failed' }), note('a', at(2, 9), 'first note')]
})

describe('summarizeDay', () => {
  it('sends nothing before the user has agreed to this recipient', async () => {
    expect(await summarizeDay(DAY)).toEqual({ status: 'confirm', recipient: 'OpenAI', count: 2 })
    expect(await summarizeDay(DAY, 'Anthropic')).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
    expect(h.settings.summaryRecipient).toBe('')
  })

  it('asks for what the user wants in it, and still forbids to make things up', async () => {
    h.settings.summaryRecipient = 'OpenAI'
    await summarizeDay(DAY)
    expect(h.sent[0].body).toContain('the decisions, and what is left to do')
    h.settings.summaryWish = 'Three sentences, no lists.'
    await summarizeDay(DAY)
    expect(h.sent[1].body).toContain('Three sentences, no lists.')
    expect(h.sent[1].body).not.toContain('the decisions, and what is left to do')
    expect(h.sent[1].body).toContain('never add or guess')
  })

  it('sends the notes of that day in their order, keeps the summary, and does not ask again', async () => {
    await summarizeDay(DAY)
    expect(await summarizeDay(DAY, 'OpenAI')).toMatchObject({ status: 'done', digest: { text: 'You planned the report.', by: 'OpenAI', from: ['a', 'b'] } })
    expect(h.sent.map((s) => s.host)).toEqual(['api.openai.com'])
    expect(h.sent[0].body).toMatch(/\[09:05\] first note.*\[14:05\] second note/)
    expect(h.sent[0].body).not.toContain('another day')
    expect(h.saved).toHaveLength(1)
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'done' })
  })

  it('asks again after a change of provider or server', async () => {
    h.settings.summaryRecipient = 'OpenAI'
    Object.assign(h.settings, { aiProvider: 'anthropic', anthropicApiKey: 'a' })
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'confirm', recipient: 'Anthropic' })
    Object.assign(h.settings, { aiProvider: 'local', aiBaseUrl: 'http://192.168.1.5:11434' })
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'confirm', recipient: '192.168.1.5:11434' })
    expect(h.sent).toEqual([])
  })

  it('takes a yes only as the answer to the question just asked', async () => {
    Object.assign(h.settings, { anthropicApiKey: 'a', aiBaseUrl: 'https://box.local', aiProvider: 'local' })
    expect(await summarizeDay('2027-01-03', 'box.local')).toMatchObject({ status: 'confirm' }) // never asked
    expect(await summarizeDay(DAY, 'box.local')).toMatchObject({ status: 'confirm' }) // asked about another day
    h.settings.aiBaseUrl = 'http://box.local' // the same name on the button, but another server
    expect(await summarizeDay(DAY, 'box.local')).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
    expect(await summarizeDay(DAY, 'box.local')).toMatchObject({ status: 'done' })
    h.settings.aiBaseUrl = 'https://box.local'
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'confirm' })
    expect(h.sent.map((s) => s.host)).toEqual(['box.local'])
  })

  it('does not hand the text to another provider when the named one has no key', async () => {
    Object.assign(h.settings, { aiProvider: '', openaiApiKey: '', anthropicApiKey: 'a' })
    await summarizeDay(DAY)
    expect(await summarizeDay(DAY, 'OpenAI')).toMatchObject({ status: 'error' })
    expect(h.sent.map((s) => s.host).filter((x) => x !== '127.0.0.1:8178')).toEqual([])
  })

  it('does not ask when the text stays on this computer', async () => {
    Object.assign(h.settings, { aiProvider: 'local', aiBaseUrl: 'http://127.0.0.1:11434' })
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'done', digest: { by: '127.0.0.1:11434' } })
    expect(h.sent.map((s) => s.host)).toEqual(['127.0.0.1:11434'])
  })

  it('sends nothing when AI is off, when the key of a server is undecided, or when there is no text', async () => {
    h.settings.cleanupEnabled = false
    expect(await summarizeDay(DAY, 'OpenAI')).toMatchObject({ status: 'error', message: expect.stringContaining('Turn on AI cleanup') })
    Object.assign(h.settings, { cleanupEnabled: true, aiBaseUrl: 'https://proxy.example.com' })
    expect(await summarizeDay(DAY, 'proxy.example.com')).toMatchObject({ status: 'error', message: expect.stringContaining('proxy.example.com') })
    h.settings.aiBaseUrl = ''
    expect(await summarizeDay('2020-01-01', 'OpenAI')).toMatchObject({ status: 'error' })
    expect(await summarizeDay({ day: DAY }, 'OpenAI')).toMatchObject({ status: 'error' })
    expect(h.sent).toEqual([])
  })

  it('says so when there is no answer, too much text, or a recording was deleted meanwhile', async () => {
    h.settings.summaryRecipient = 'OpenAI'
    h.answer = ''
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'error', message: expect.stringContaining('OpenAI did not give a summary') })
    expect((await summarizeDay(DAY) as { message: string }).message).not.toContain('a lot of text')
    h.notes = [note('a', at(2, 9), 'x'.repeat(30_000))]
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'error', message: expect.stringContaining('may be more than the model takes') })
    h.answer = 'Short.'
    h.keep = false
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'error', message: expect.stringContaining('deleted meanwhile') })
    h.sent = []
    h.notes = [note('a', at(2, 9), 'x'.repeat(200_001))]
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'error', message: expect.stringContaining('too much text') })
    expect(h.sent).toEqual([])
  })

  it('names the recipient the way the user entered it', () => {
    expect(aiRecipient({ aiProvider: 'local', aiBaseUrl: '' } as never)).toEqual({ name: 'this computer', onDevice: true })
    expect(aiRecipient({ aiProvider: 'openai', aiBaseUrl: 'https://proxy.example.com/v1' } as never)).toEqual({ name: 'proxy.example.com', onDevice: false })
    expect(aiRecipient({ aiProvider: 'replicate' } as never)).toEqual({ name: 'Replicate', onDevice: false })
  })
})

describe('the summary of a week', () => {
  const WEEK = 'week-2026-12-28' // ends on 2027-01-03
  it('takes the whole week in order, says which day each note is from, and is kept apart from the day', async () => {
    h.notes.unshift(note('later', at(4, 9), 'next week'))
    expect(await summarizeDay(WEEK)).toEqual({ status: 'confirm', recipient: 'OpenAI', count: 3 })
    expect(h.sent).toEqual([])
    expect(await summarizeDay(WEEK, 'OpenAI')).toMatchObject({ status: 'done', digest: { from: ['a', 'b', 'c'] } })
    expect(h.sent[0].body).toMatch(/\[2027-01-02 09:05\] first note.*\[2027-01-02 14:05\] second note.*\[2027-01-03 09:05\] another day/)
    expect(h.sent[0].body).not.toContain('next week')
    expect(h.saved).toMatchObject([{ day: WEEK }])
  })
  it('a yes about a day is not the answer about the week', async () => {
    await summarizeDay(DAY)
    expect(await summarizeDay(WEEK, 'OpenAI')).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
  })
  it('uses the yes to summaries, and never the one to sorting', async () => {
    h.settings.sortRecipient = 'OpenAI'
    expect(await summarizeDay(WEEK)).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
    expect(h.settings.summaryRecipient).toBe('')
    h.settings.summaryRecipient = 'OpenAI'
    expect(await summarizeDay(WEEK)).toMatchObject({ status: 'done' })
  })
  it('only starts on a Monday, and a week is never sorted', async () => {
    h.settings.summaryRecipient = 'OpenAI'
    expect(await summarizeDay('week-2027-01-02')).toMatchObject({ status: 'error' })
    expect(await sortDay(WEEK)).toMatchObject({ status: 'error' })
    expect(h.sent).toEqual([])
  })
})

describe('sortDay', () => {
  it('asks like the summary does, and sends nothing before', async () => {
    expect(await sortDay(DAY)).toEqual({ status: 'confirm', recipient: 'OpenAI', count: 2 })
    expect(h.sent).toEqual([])
    expect(h.filled).toBeNull()
  })

  it('sends only recordings without a category, and takes over what it knows', async () => {
    h.notes[1].category = 'work'
    h.notes.push(note('z', at(2, 8), 'buy milk'))
    h.answer = '```json\n{"1":"shopping","2":"Nonsense","9":"Work"}\n```'
    await summarizeDay(DAY)
    expect(await sortDay(DAY, 'OpenAI')).toMatchObject({ status: 'confirm' }) // that was the other question
    expect(await sortDay(DAY, 'OpenAI')).toEqual({ status: 'done', sorted: 1 })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].body).not.toContain('second note')
    expect([...h.filled!]).toEqual([['z', 'mine']])
  })

  it('a remembered yes to the summary is not a yes to the sorting, nor the other way round', async () => {
    h.settings.summaryRecipient = 'OpenAI'
    expect(await sortDay(DAY)).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
    h.answer = '{"1":"Work"}'
    expect(await sortDay(DAY, 'OpenAI')).toMatchObject({ status: 'done' })
    expect(await sortDay(DAY)).toMatchObject({ status: 'done' }) // it does remember its own
    h.settings.summaryRecipient = ''
    h.sent = []
    expect(await summarizeDay(DAY)).toMatchObject({ status: 'confirm' })
    expect(h.sent).toEqual([])
  })

  it('does not bring back a category that was deleted while the model was thinking', async () => {
    h.settings.sortRecipient = 'OpenAI'
    h.answer = '{"1":"Shopping","2":"Work"}'
    const going = sortDay(DAY)
    h.settings = { ...h.settings, customCategories: [] }
    await going
    expect([...h.filled!]).toEqual([['b', 'work']])
  })

  it('changes nothing when the answer cannot be read, or when there is nothing to sort', async () => {
    h.settings.sortRecipient = 'OpenAI'
    h.answer = 'Sure, here you go!'
    expect(await sortDay(DAY)).toMatchObject({ status: 'error', message: expect.stringContaining('Nothing was changed') })
    for (const n of h.notes) n.category = 'work'
    h.sent = []
    expect(await sortDay(DAY)).toMatchObject({ status: 'error' })
    expect(h.sent).toEqual([])
    expect(h.filled).toBeNull()
  })

  it('reads only notes and categories that exist', () => {
    expect([...readSorting('{"1":"Work","0":"Work","-1":"Work","x":"Work","2":5}', ['a', 'b'], [])!]).toEqual([['a', 'work']])
    expect(readSorting('["Work"]', ['a'], [])).toBeNull()
    expect(readSorting('', ['a'], [])).toBeNull()
  })
})

describe('writeTemplate', () => {
  it('sends only the description, and only to the recipient the screen named', async () => {
    h.answer = 'Turn it into a haiku.'
    expect(await writeTemplate('a haiku', 'Anthropic')).toMatchObject({ ok: false })
    expect(await writeTemplate(' ', 'OpenAI')).toMatchObject({ ok: false })
    expect(await writeTemplate('x'.repeat(2001), 'OpenAI')).toMatchObject({ ok: false })
    expect(h.sent).toEqual([])
    expect(await writeTemplate('a haiku', 'OpenAI')).toEqual({ ok: true, prompt: 'Turn it into a haiku.' })
    expect(h.sent.map((s) => s.host)).toEqual(['api.openai.com'])
    expect(h.sent[0].body).not.toContain('first note')
  })
  it('sends nothing while it is not decided which key a server gets', async () => {
    h.settings.aiBaseUrl = 'https://proxy.example.com'
    expect(await writeTemplate('a haiku', 'proxy.example.com')).toMatchObject({ ok: false, message: expect.stringContaining('Choose below which key') })
    expect(h.sent).toEqual([])
  })
  it('does nothing while AI cleanup is off', async () => {
    h.settings.cleanupEnabled = false
    expect(await writeTemplate('a haiku', 'OpenAI')).toMatchObject({ ok: false })
    expect(h.sent).toEqual([])
  })
})
