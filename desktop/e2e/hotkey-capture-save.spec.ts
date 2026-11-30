import { test, expect } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow, openTab } from './helpers'

// Shortcut recorder: Change -> press combo -> Save persists, re-registers, survives reopen.
// Media keys cannot be pressed by automation: the main->renderer IPC leg is simulated.
// A running Whisperio may already own Play/Pause on a developer PC: E2E_MEDIA_KEY picks another.
const MEDIA = process.env['E2E_MEDIA_KEY'] ?? 'MediaPlayPause'
const COMMAND = process.env['E2E_COMMAND_KEY'] ?? 'Ctrl+Shift+C'

test('Change -> combo -> Save persists and registers the new hotkey', async () => {
  const launched = await launchApp()
  try {
    const page = await openSettingsWindow(launched.app)
    await openTab(page, 'Hotkeys')
    await expect(page.getByRole('button', { name: 'Use media Play/Pause key' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Change' }).first().click()
    // capture mode grabs media keys in main
    const mediaDuring = await launched.app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), MEDIA)
    expect(mediaDuring).toBe(true)

    // Ctrl+Shift+D, releasing Shift BEFORE the letter (the case that used to get stuck)
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.down('D')
    await page.keyboard.up('Shift')
    await page.keyboard.up('D')
    await page.keyboard.up('Control')

    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
    // nothing persisted before Save
    expect(((await page.evaluate(() => window.api.settings.load())) as { dictationHotkey: string }).dictationHotkey).toBe('')
    const mediaAfter = await launched.app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), MEDIA)
    expect(mediaAfter).toBe(false)

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Shortcut saved and active')).toBeVisible()
    expect(((await page.evaluate(() => window.api.settings.load())) as { dictationHotkey: string }).dictationHotkey).toBe('Ctrl+Shift+D')
    expect(await launched.app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Ctrl+Shift+D'))).toBe(true)

    // reopen the window: still there
    await page.close()
    const page2 = await openSettingsWindow(launched.app)
    expect(((await page2.evaluate(() => window.api.settings.load())) as { dictationHotkey: string }).dictationHotkey).toBe('Ctrl+Shift+D')
  } finally {
    await closeApp(launched)
  }
})

test('media key forwarded by main is captured, Cancel restores hotkeys', async () => {
  const launched = await launchApp({ settings: { commandHotkey: COMMAND } })
  try {
    const page = await openSettingsWindow(launched.app)
    await openTab(page, 'Hotkeys')
    await page.getByRole('button', { name: 'Change' }).nth(1).click() // Dictate & Send
    await launched.app.evaluate(({ BrowserWindow }, k) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('settings.html'))
      w?.webContents.send('hotkeys:captured', k)
    }, MEDIA)
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Shortcut saved and active')).toBeVisible()
    expect(((await page.evaluate(() => window.api.settings.load())) as { dictateAndSendHotkey: string }).dictateAndSendHotkey).toBe(MEDIA)
    expect(await launched.app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), MEDIA)).toBe(true)

    // Cancel path: nothing changes
    await page.getByRole('button', { name: 'Change' }).nth(2).click()
    await page.keyboard.down('F9'); await page.keyboard.up('F9')
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect(((await page.evaluate(() => window.api.settings.load())) as { commandHotkey: string }).commandHotkey).toBe(COMMAND)
    expect(await launched.app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), COMMAND)).toBe(true)
  } finally {
    await closeApp(launched)
  }
})
