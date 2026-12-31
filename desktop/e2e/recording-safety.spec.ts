import { test, expect } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow, type LaunchedApp } from './helpers'

const FAKE_MIC = ['--use-fake-device-for-media-stream']
const barVisible = (l: LaunchedApp): Promise<boolean> =>
  l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('overlay') && w.isVisible()))

test('a conversation outlives the settings window and a killed app', async () => {
  let l = await launchApp({ args: FAKE_MIC })
  try {
    const page = await openSettingsWindow(l.app)
    expect(await page.evaluate(() => Promise.all([window.api.conversation.start(), window.api.conversation.start()]))).toEqual([true, false])
    const bar = l.app.windows().find((w) => w.url().includes('overlay'))!
    await bar.getByTestId('overlay-stop').waitFor()
    await page.close()
    await bar.waitForTimeout(2000)
    expect(await barVisible(l)).toBe(true)
    await expect(bar.getByTestId('overlay-stop')).toBeVisible()

    const exited = new Promise((r) => l.app.process().once('exit', r))
    l.app.process().kill('SIGKILL')
    await exited
    l = await launchApp({ args: FAKE_MIC, userDataDir: l.userDataDir })
    const again = await openSettingsWindow(l.app)
    await expect.poll(() => again.evaluate(async () => (await window.api.recordings.list()).map((r) => [r.provider, r.status, r.size > 1000])))
      .toEqual([['conversation', 'failed', true]])
  } finally {
    await closeApp(l)
  }
})

test('Stop on the bar saves the conversation at once and hides the bar', async () => {
  const l = await launchApp({ args: FAKE_MIC })
  try {
    const page = await openSettingsWindow(l.app)
    await page.evaluate(() => window.api.conversation.start())
    const bar = l.app.windows().find((w) => w.url().includes('overlay'))!
    await bar.getByTestId('overlay-stop').waitFor()
    await bar.waitForTimeout(2000)
    await bar.getByTestId('overlay-stop').click()
    await expect.poll(() => page.evaluate(async () => (await window.api.recordings.list()).length)).toBe(1)
    await expect.poll(() => barVisible(l)).toBe(false)
  } finally {
    await closeApp(l)
  }
})

test('settings show microphone names without opening the microphone', async () => {
  const l = await launchApp({ args: FAKE_MIC })
  try {
    const page = await openSettingsWindow(l.app)
    await page.evaluate(() => {
      const w = window as unknown as { __mic: number }
      w.__mic = 0
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = (c) => { w.__mic++; return open(c) }
    })
    await page.getByRole('button', { name: 'Audio', exact: true }).click()
    const names = await page.getByLabel('Input device').locator('option').allInnerTexts()
    expect(names.some((n) => /fake/i.test(n))).toBe(true)
    expect(await page.evaluate(() => (window as unknown as { __mic: number }).__mic)).toBe(0)
  } finally {
    await closeApp(l)
  }
})

test('the spell checker, which downloads dictionaries, is off', async () => {
  const l = await launchApp()
  try {
    expect(await l.app.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled())).toBe(false)
  } finally {
    await closeApp(l)
  }
})
