import { test, expect } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow, openTab, type LaunchedApp } from './helpers'

test('what was typed on the notepad a moment ago is there after the program is killed', async () => {
  let launched: LaunchedApp = await launchApp()
  const open = async (): Promise<ReturnType<Awaited<ReturnType<typeof openSettingsWindow>>['getByLabel']>> => {
    const page = await openSettingsWindow(launched.app)
    await openTab(page, 'Recordings')
    await page.getByRole('button', { name: 'Notepad' }).click()
    return page.getByLabel('Your notes, Today')
  }
  try {
    const box = await open()
    await expect(box).toBeEditable()
    await box.pressSequentially('do not lose this', { delay: 30 })
    await box.page().waitForTimeout(1000)
    const gone = new Promise((done) => launched.app.process().once('exit', done))
    launched.app.process().kill('SIGKILL')
    await gone
    launched = await launchApp({ userDataDir: launched.userDataDir })
    await expect(await open()).toHaveValue('do not lose this')
  } finally {
    await closeApp(launched)
  }
})
