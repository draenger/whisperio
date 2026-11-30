import { test, expect } from '@playwright/test'
import { clipboardGuard, launchApp, closeApp, mainLogTail, openSettingsWindow } from './helpers'
import {
  FAKE_MIC_ARGS, cli, desktopE2eEnabled, focusTarget, foreground, launchTarget,
  overlayPage, startMockStt, sttSettings
} from './desktopHarness'

test('window lock is on by default and shown in settings', async () => {
  const launched = await launchApp()
  try {
    const page = await openSettingsWindow(launched.app)
    const settings = (await page.evaluate(() => window.api.settings.load())) as {
      lockTargetWindow: boolean
      pinnedWindow: unknown
    }
    expect(settings.lockTargetWindow).toBe(true)
    expect(settings.pinnedWindow).toBeNull()
    if (process.platform === 'win32') await expect(page.getByText('No window pinned')).toBeVisible()
  } finally {
    await closeApp(launched)
  }
})

test.describe('real desktop input', () => {
  test.skip(!desktopE2eEnabled, 'set WHISPERIO_E2E_DESKTOP=1 on Windows (moves focus, pastes)')

  test('pin a window in settings: dictation lands there from any other window', async () => {
    const stt = await startMockStt('first message')
    const launched = await launchApp({ settings: sttSettings(stt), args: FAKE_MIC_ARGS })
    const clipboard = await clipboardGuard(launched.app)
    const pinned = await launchTarget('Whisperio E2E Pinned')
    const elsewhere = await launchTarget('Whisperio E2E Elsewhere')
    try {
      const page = await openSettingsWindow(launched.app)
      await page.getByRole('button', { name: 'Choose window' }).click()
      await page.getByRole('button', { name: 'Pin Whisperio E2E Pinned' }).click()
      const current = page.getByTestId('pinned-window-current')
      await expect(current).toContainText('Whisperio E2E Pinned')
      await expect(current).toContainText('ready')
      await page.screenshot({ path: 'test-results/settings-pinned.png' })

      const overlay = await overlayPage(launched.app)
      const dictate = async (flag: string): Promise<void> => {
        await focusTarget(elsewhere)
        await cli(launched.app, flag === '--send' ? '--send' : '--start')
        await expect(overlay.getByText('Whisperio E2E', { exact: false })).toBeVisible()
        await overlay.waitForTimeout(1500)
        await overlay.screenshot({ path: 'test-results/overlay-pinned.png' })
        await cli(launched.app, flag === '--send' ? '--send' : '--stop')
      }

      await dictate('--stop')
      await expect.poll(() => pinned.value()).toBe('first message')
      expect(foreground()).toBe(pinned.hwnd)
      expect(await elsewhere.value()).toBe('')
      expect(await pinned.enters()).toBe(0)

      stt.setText(' second message')
      await dictate('--send')
      await expect.poll(() => pinned.enters()).toBe(1)
      expect(await pinned.value()).toContain('second message')
      expect(await elsewhere.value()).toBe('')

      // pinned window closed: nothing is typed anywhere else, text stays on the clipboard
      await pinned.close()
      stt.setText('must not be typed')
      await dictate('--send')
      await expect
        .poll(() => launched.app.evaluate(({ clipboard: c }) => c.readText()))
        .toBe('must not be typed')
      await overlay.waitForTimeout(1000)
      expect(await elsewhere.value()).toBe('')
      expect(await elsewhere.enters()).toBe(0)
      await page.bringToFront()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(current).toContainText('not found')

      await page.getByRole('button', { name: 'Unpin' }).click()
      await expect(current).toContainText('No window pinned')
    } finally {
      if (test.info().errors.length) console.log(mainLogTail(launched.app))
      await pinned.close()
      await elsewhere.close()
      await clipboard.restore()
      await closeApp(launched)
      await stt.close()
    }
  })

  test('window lock (default) brings the starting window back before pasting', async () => {
    const stt = await startMockStt('locked text')
    const launched = await launchApp({ settings: sttSettings(stt), args: FAKE_MIC_ARGS })
    const clipboard = await clipboardGuard(launched.app)
    const start = await launchTarget('Whisperio E2E Start')
    const other = await launchTarget('Whisperio E2E Other')
    try {
      const overlay = await overlayPage(launched.app)
      await focusTarget(start)
      await cli(launched.app, '--start')
      await expect(overlay.getByRole('button', { name: 'Stop and transcribe' })).toBeVisible()
      await overlay.waitForTimeout(1500)
      await focusTarget(other)
      await cli(launched.app, '--stop')
      await expect.poll(() => start.value()).toBe('locked text')
      expect(await other.value()).toBe('')
    } finally {
      if (test.info().errors.length) console.log(mainLogTail(launched.app))
      await start.close()
      await other.close()
      await clipboard.restore()
      await closeApp(launched)
      await stt.close()
    }
  })
})
