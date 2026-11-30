import { test, expect } from '@playwright/test'
import { clipboardGuard, launchApp, closeApp, openSettingsWindow, openTab } from './helpers'
import {
  FAKE_MIC_ARGS, cli, desktopE2eEnabled, focusTarget, launchTarget, overlayPage, startMockStt,
  sttSettings
} from './desktopHarness'

test('the toggle persists', async () => {
  const launched = await launchApp()
  try {
    const page = await openSettingsWindow(launched.app)
    await openTab(page, 'Hotkeys')
    await page.getByText('Always send after dictating').click()
    await expect
      .poll(async () =>
        ((await page.evaluate(() => window.api.settings.load())) as { dictateAlwaysSends: boolean })
          .dictateAlwaysSends)
      .toBe(true)
  } finally {
    await closeApp(launched)
  }
})

test.describe('real desktop input', () => {
  test.skip(!desktopE2eEnabled, 'set WHISPERIO_E2E_DESKTOP=1 on Windows (moves focus, pastes)')

  for (const on of [false, true]) {
    test(`ordinary dictation ${on ? 'presses' : 'does not press'} Enter when the toggle is ${on ? 'on' : 'off'}`, async () => {
      const stt = await startMockStt('send me')
      const launched = await launchApp({
        settings: { ...sttSettings(stt), dictateAlwaysSends: on },
        args: FAKE_MIC_ARGS
      })
      const clipboard = await clipboardGuard(launched.app)
      const target = await launchTarget()
      try {
        const overlay = await overlayPage(launched.app)
        await focusTarget(target)
        await cli(launched.app, '--start')
        await expect(overlay.getByRole('button', { name: 'Stop and transcribe' })).toBeVisible()
        await overlay.waitForTimeout(1500)
        await cli(launched.app, '--stop')
        await expect.poll(() => target.value()).toContain('send me')
        await overlay.waitForTimeout(800)
        expect(await target.enters()).toBe(on ? 1 : 0)
      } finally {
        await target.close()
        await clipboard.restore()
        await closeApp(launched)
        await stt.close()
      }
    })
  }
})
