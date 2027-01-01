import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { launchApp, closeApp, openSettingsWindow, openTab } from './helpers'

const DAY = 86_400_000

test('old recordings are deleted only after the next start, and only the old ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whisperio-e2e-'))
  mkdirSync(join(dir, 'recordings'))
  const made = (id: string, days: number, more: object = {}) => {
    const filepath = join(dir, 'recordings', `${id}.webm`)
    writeFileSync(filepath, 'audio')
    return { id, filename: `${id}.webm`, filepath, timestamp: Date.now() - days * DAY, duration: 1, status: 'completed' as const, provider: 'openai', transcription: id, size: 5, ...more }
  }
  const failed = { status: 'failed' as const, transcription: undefined }
  const recordings = [made('old', 40), made('old-failed', 39, failed), made('new', 20)]
  const there = (): boolean[] => recordings.map((r) => existsSync(r.filepath))
  // The clock was fine an hour ago.
  writeFileSync(join(dir, 'clock.json'), JSON.stringify({ seen: Date.now() - 3_600_000, waitUntil: 0 }))
  // The app looks once a day. Here a day is a moment, and every look leaves its time in clock.json.
  const shortDay = join(dir, 'short-day.cjs')
  writeFileSync(shortDay, `const real = setInterval; globalThis.setInterval = (f, ms, ...a) => real(f, ms === ${DAY} ? 200 : ms, ...a)`)
  const seen = (): number => JSON.parse(readFileSync(join(dir, 'clock.json'), 'utf-8')).seen

  const first = await launchApp({ userDataDir: dir, recordings, settings: { checkForUpdates: false }, args: ['-r', shortDay] })
  const page = await openSettingsWindow(first.app)
  await openTab(page, 'Audio')
  await page.getByLabel('Delete old recordings').selectOption('30')
  await expect.poll(() => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf-8')).deleteAfterDays).toBe(30)
  const chosen = Date.now()
  await expect.poll(() => seen() > chosen + 500).toBe(true)
  expect(there()).toEqual([true, true, true])
  await first.app.close()
  expect(there()).toEqual([true, true, true])

  // The clock went forward by two months since the last look: nothing is deleted, also not at the next looks.
  writeFileSync(join(dir, 'clock.json'), JSON.stringify({ seen: Date.now() - 60 * DAY, waitUntil: 0 }))
  const jumped = await launchApp({ userDataDir: dir, args: ['-r', shortDay] })
  const started = Date.now()
  await expect.poll(() => seen() > started + 500).toBe(true)
  await jumped.app.close()
  expect(there()).toEqual([true, true, true])

  writeFileSync(join(dir, 'clock.json'), JSON.stringify({ seen: Date.now(), waitUntil: 0 }))
  const second = await launchApp({ userDataDir: dir })
  try {
    await expect.poll(there).toEqual([false, true, true])
    const index = JSON.parse(readFileSync(join(dir, 'recordings', 'index.json'), 'utf-8'))
    expect(index.recordings.map((r: { transcription?: string }) => r.transcription)).toEqual(['old', undefined, 'new'])
  } finally {
    await closeApp(second)
  }
})

test('a window cannot store a yes to sending, or which keys are fine', async () => {
  const l = await launchApp({ settings: { checkForUpdates: false } })
  try {
    const page = await openSettingsWindow(l.app)
    await page.evaluate(() => window.api.settings.save({ summaryRecipient: 'OpenAI', sortRecipient: 'OpenAI', uncheckedKeys: ['groq'], transcriptionPrompt: 'saved' } as never))
    const stored = JSON.parse(readFileSync(join(l.userDataDir, 'settings.json'), 'utf-8'))
    expect(stored.transcriptionPrompt).toBe('saved')
    expect([stored.summaryRecipient || '', stored.sortRecipient || '', stored.uncheckedKeys ?? []]).toEqual(['', '', []])
  } finally {
    await closeApp(l)
  }
})
