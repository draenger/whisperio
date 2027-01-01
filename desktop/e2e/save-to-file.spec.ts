import { test, expect } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { launchApp, closeApp, openSettingsWindow, openTab, type LaunchedApp, type SeedRecording } from './helpers'

// "Save to file" and "Save this day" in the real app. The system dialogs are replaced: a test cannot click them.
const noon = new Date(new Date().setHours(12, 0, 0, 0)).getTime()
const note = (id: string, minutes: number, transcription?: string): SeedRecording => ({
  id, filename: `${id}.webm`, filepath: `${id}.webm`, timestamp: noon + minutes * 60_000, duration: 5, size: 10,
  status: transcription ? 'completed' : 'failed', provider: 'openai', transcription
})
const RECORDINGS = [note('one', 0, 'Zażółć gęślą jaźń'), note('two', 5, 'The second note'), note('none', 7)]

/** Answers the dialogs and notes down what they said. */
const answer = (l: LaunchedApp, filePath: string | null, button = 0): Promise<void> =>
  l.app.evaluate(({ dialog }, a) => {
    const seen: string[] = []
    ;(globalThis as unknown as { __dialogs: string[] }).__dialogs = seen
    dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => { seen.push(o.message); return { response: a.button } }) as never
    dialog.showSaveDialog = (async (_w: unknown, o: { title: string }) => {
      seen.push(o.title)
      return { canceled: a.filePath === null, filePath: a.filePath ?? '' }
    }) as never
  }, { filePath, button })
const dialogs = (l: LaunchedApp): Promise<string[]> => l.app.evaluate(() => (globalThis as unknown as { __dialogs: string[] }).__dialogs)

test('a note and a whole day are saved where the user says, and nothing is called saved that is not', async () => {
  const l = await launchApp({ recordings: RECORDINGS })
  try {
    const folder = join(l.userDataDir, 'my notes')
    mkdirSync(folder)
    const page = await openSettingsWindow(l.app)
    await openTab(page, 'Recordings')

    const day = join(folder, 'day.md')
    await answer(l, day)
    await page.getByRole('button', { name: /^More, / }).click()
    await page.getByRole('menuitem', { name: 'Save this day' }).click()
    await expect(page.getByRole('button', { name: /^Saved, / })).toBeVisible()
    expect(await dialogs(l)).toEqual(['Save 2 notes'])
    expect(readFileSync(day, 'utf8')).toMatch(/^# [\d-]+\n\n## 12:00\n5 s, OpenAI\n\nZażółć gęślą jaźń\n\n## 12:05\n5 s, OpenAI\n\nThe second note\n$/)

    await page.getByText('Zażółć gęślą jaźń').click()
    const save = page.getByRole('button', { name: 'Save to file' })
    await answer(l, null)
    await save.click()
    await expect.poll(() => dialogs(l)).toEqual(['Save note'])
    await expect(page.getByText('✓ Saved')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)

    await answer(l, join(folder, 'missing', 'note.md'))
    await save.click()
    await expect(page.getByRole('alert')).toContainText('The file was not saved')
    await expect(page.getByText('✓ Saved')).toHaveCount(0)
  } finally {
    await closeApp(l)
  }
})

test('with encrypted history the user is told first that the file is not encrypted', async () => {
  const l = await launchApp({ settings: { encryptHistory: true }, recordings: RECORDINGS })
  try {
    const file = join(l.userDataDir, 'note.txt')
    writeFileSync(file, 'old')
    const page = await openSettingsWindow(l.app)
    await openTab(page, 'Recordings')
    await page.getByText('The second note').click()
    const save = page.getByRole('button', { name: 'Save to file' })
    await answer(l, file, 1)
    await save.click()
    await expect.poll(() => dialogs(l)).toEqual(['This file will not be encrypted'])
    expect(readFileSync(file, 'utf8')).toBe('old')
    await answer(l, file, 0)
    await save.click()
    await expect(page.getByText('✓ Saved')).toBeVisible()
    expect(await dialogs(l)).toEqual(['This file will not be encrypted', 'Save note'])
    expect(readFileSync(file, 'utf8')).toContain('The second note')
  } finally {
    await closeApp(l)
  }
})
