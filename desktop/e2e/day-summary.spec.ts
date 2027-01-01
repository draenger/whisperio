import { test, expect } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow, openTab } from './helpers'

/** Nothing here reaches the network: the question comes before any request. */
test('no window can store or skip the yes to a summary; Enter pressed again and again does not give it', async () => {
  const at = new Date(2024, 2, 10, 9).getTime()
  const launched = await launchApp({
    settings: { aiProvider: 'local', aiBaseUrl: 'http://192.0.2.7:11434' },
    recordings: [{ id: 'rec-1-a', filename: 'a.webm', filepath: '', timestamp: at, duration: 1, status: 'completed', provider: 'openai', transcription: 'buy milk', size: 1 }]
  })
  try {
    const page = await openSettingsWindow(launched.app)
    const first = await page.evaluate(async () => {
      const to = '192.0.2.7:11434'
      for (const summaryRecipient of [to, `http://${to}`]) await window.api.settings.save({ summaryRecipient })
      return window.api.recordings.summarizeDay('2024-03-10', to)
    })
    expect(first).toEqual({ status: 'confirm', recipient: '192.0.2.7:11434', count: 1 })

    await openTab(page, 'Recordings')
    const button = page.getByRole('button', { name: 'Summarize day' })
    await button.focus()
    await page.keyboard.press('Enter')
    const question = page.getByRole('alertdialog')
    await expect(question).toContainText('sent to 192.0.2.7:11434')
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(question).toHaveCount(0)
    await expect(button).toBeFocused()
  } finally {
    await closeApp(launched)
  }
})
