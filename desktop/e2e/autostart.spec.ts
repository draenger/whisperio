import { test, expect } from '@playwright/test'
import { writeFileSync } from 'fs'
import { launchApp, closeApp, openSettingsWindow, openTab } from './helpers'

// The start with Windows is switched off in Windows itself. What Windows says and is told is made up here, the rest is real.
// It counts as installed only from "ready" on: before that, an installed program would take the real profile.
const INSTALLED = `
const { app } = require('electron')
globalThis.told = []; globalThis.opened = 0; globalThis.starts = false
app.once('ready', () => {
  Object.defineProperty(app, 'isPackaged', { value: true })
  app.setLoginItemSettings = (s) => { told.push(s.openAtLogin === true); starts = s.openAtLogin === true }
})`
const SHOTS = process.env['UI_SHOTS']

for (const theme of SHOTS ? ['dark', 'light'] : ['dark']) for (const textSize of [100, 140]) {
  test(`an ordinary save leaves the choice made in Windows alone, ${theme}, ${textSize} %`, async () => {
    const first = test.info().outputPath('first.cjs')
    writeFileSync(first, INSTALLED)
    const l = await launchApp({
      args: ['-r', first, `--force-device-scale-factor=${SHOTS ? 2 : 1}`],
      settings: { providerChain: ['openai'], openaiApiKey: 'example', openaiBaseUrl: 'http://127.0.0.1:9/v1', launchAtStartup: true, startupAsked: true, commandHotkeyAsked: true, checkForUpdates: false, commandHotkey: '', theme, textSize, dictationHotkey: 'MediaPlayPause', hotkeyMode: 'hold' }
    })
    try {
      await l.app.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { told: boolean[]; opened: number; starts: boolean }
        Object.assign(g, { told: [], starts: false }) // what happens at the start on Windows is in startupSettings.test.ts
        ipcMain.removeHandler('settings:startsWithSystem')
        ipcMain.handle('settings:startsWithSystem', () => g.starts)
        ipcMain.removeHandler('settings:openStartupApps')
        ipcMain.handle('settings:openStartupApps', () => { g.opened++ })
      })
      const told = (): Promise<boolean[]> => l.app.evaluate(() => (globalThis as unknown as { told: boolean[] }).told)
      const page = await openSettingsWindow(l.app)
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')) }) // the window may have been open before
      const note = page.getByText('The automatic start is switched off in Windows')
      await expect(note).toBeVisible()
      const shot = async (name: string): Promise<void> => {
        if (!SHOTS) return
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${SHOTS}/${name}-${theme}-${textSize}.png` })
      }
      await note.scrollIntoViewIfNeeded()
      await shot('autostart')
      await page.getByRole('button', { name: 'Open Windows settings' }).click()
      await expect.poll(() => l.app.evaluate(() => (globalThis as unknown as { opened: number }).opened)).toBe(1)

      // Another setting, which sends the whole form.
      const saved = (key: string): Promise<unknown> => page.evaluate(async (k) => (await window.api.settings.load() as unknown as Record<string, unknown>)[k], key)
      await page.getByText('Restore my previous clipboard after pasting').click()
      await expect.poll(() => saved('restoreClipboard')).toBe(true)
      expect(await told()).toEqual([])
      await expect(note).toBeVisible()

      // The person's own switch in the program does count.
      const own = page.getByText('Start with the computer', { exact: true })
      await own.click()
      await expect.poll(told).toEqual([false])
      await expect(note).toBeHidden()
      await own.click()
      await expect.poll(told).toEqual([false, true])
      await expect(note).toBeHidden()

      await openTab(page, 'Hotkeys')
      await expect(page.getByText('Dictation Hotkey', { exact: true })).toBeVisible()
      await page.getByText('Dictation Hotkey', { exact: true }).evaluate((el) => el.scrollIntoView())
      await shot('hotkeys')
    } finally {
      await closeApp(l)
    }
  })
}
