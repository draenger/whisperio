import { test, expect } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow, type LaunchedApp } from './helpers'

// Ctrl+Shift+C for Command Mode comes from 1.6.1. A settings file from then is asked about it, once.
for (const [answer, hotkey] of [['Keep it', 'Ctrl+Shift+C'], ['Remove it', '']]) {
  test(`"${answer}" is remembered, and the hotkey is ${hotkey ? 'still' : 'no longer'} taken`, async () => {
    let l: LaunchedApp = await launchApp({ settings: { providerChain: ['openai'] } })
    const taken = (): Promise<boolean> => l.app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Ctrl+Shift+C'))
    const question = 'Do you use Ctrl+Shift+C for Command Mode?'
    try {
      let page = await openSettingsWindow(l.app)
      await expect(page.getByText(question)).toBeVisible()
      await expect.poll(taken).toBe(true)
      await page.getByRole('button', { name: answer }).click()
      await expect(page.getByText(question)).toBeHidden()
      await expect.poll(taken).toBe(!!hotkey)
      await expect.poll(() => page.evaluate(async () => {
        const s = await window.api.settings.load()
        return [s.commandHotkey, s.commandHotkeyAsked]
      })).toEqual([hotkey, true])

      const { userDataDir } = l
      await l.app.close()
      l = await launchApp({ userDataDir })
      page = await openSettingsWindow(l.app)
      await expect(page.getByText('Startup').first()).toBeVisible()
      await expect(page.getByText(question)).toBeHidden()
      await expect.poll(taken).toBe(!!hotkey)
    } finally {
      await closeApp(l)
    }
  })
}
