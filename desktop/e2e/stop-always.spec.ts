import { test, expect } from '@playwright/test'
import { clipboardGuard, launchApp, closeApp } from './helpers'
import {
  FAKE_MIC_ARGS, VK, cli, desktopE2eEnabled, focusTarget, foreground, launchTarget,
  overlayPage, pressKeys, realClick, startMockStt, sttSettings
} from './desktopHarness'

// A recording must always be stoppable, even when the media key that started it
// never arrives again (Bluetooth headset in hands-free mode).

test('media-key dictation: overlay Stop and Cancel buttons end the recording', async () => {
  const stt = await startMockStt('')
  const launched = await launchApp({
    settings: { ...sttSettings(stt), dictationHotkey: 'MediaStop' },
    args: FAKE_MIC_ARGS
  })
  try {
    const overlay = await overlayPage(launched.app)
    const registered = await launched.app.evaluate(({ globalShortcut }) => ({
      media: globalShortcut.isRegistered('MediaStop'),
      backup: globalShortcut.isRegistered('Ctrl+Shift+Space')
    }))
    expect(registered).toEqual({ media: true, backup: true })

    await cli(launched.app, '--start')
    const stop = overlay.getByRole('button', { name: 'Stop and transcribe' })
    await expect(stop).toBeVisible()
    await expect(overlay.getByRole('button', { name: 'Cancel recording' })).toBeVisible()
    await overlay.waitForTimeout(1500)
    await overlay.screenshot({ path: 'test-results/overlay-recording.png' })
    // the whole pill (both buttons included) fits inside the overlay window
    expect(await overlay.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await stop.click()
    await expect.poll(() => stt.requests()).toBe(1)
    await expect(stop).toHaveCount(0)

    await cli(launched.app, '--start')
    await expect(stop).toBeVisible()
    await overlay.waitForTimeout(1200)
    await overlay.getByRole('button', { name: 'Cancel recording' }).click()
    await expect(stop).toHaveCount(0)
    await overlay.waitForTimeout(1000)
    expect(stt.requests()).toBe(1)
  } finally {
    await closeApp(launched)
    await stt.close()
  }
})

test.describe('real desktop input', () => {
  test.skip(!desktopE2eEnabled, 'set WHISPERIO_E2E_DESKTOP=1 on Windows (sends real keys and clicks)')

  test('keyboard backup, mouse Stop without stealing focus, and Escape', async () => {
    const stt = await startMockStt('')
    const launched = await launchApp({
      settings: { ...sttSettings(stt), dictationHotkey: 'MediaStop', lockTargetWindow: false },
      args: FAKE_MIC_ARGS
    })
    const clipboard = await clipboardGuard(launched.app)
    const target = await launchTarget()
    try {
      const overlay = await overlayPage(launched.app)
      const stop = overlay.getByRole('button', { name: 'Stop and transcribe' })

      // 1. start with the media key, stop with the keyboard backup
      await focusTarget(target)
      pressKeys(VK.MEDIA_STOP)
      await expect(stop).toBeVisible()
      await overlay.waitForTimeout(1500)
      pressKeys(VK.CONTROL, VK.SHIFT, VK.SPACE)
      await expect.poll(() => stt.requests()).toBe(1)
      await expect(stop).toHaveCount(0)

      // 2. real mouse click on Stop: text lands in the target, focus never left it
      stt.setText('stopped with the mouse')
      await focusTarget(target)
      pressKeys(VK.MEDIA_STOP)
      await expect(stop).toBeVisible()
      await overlay.waitForTimeout(1500)
      await realClick(launched.app, overlay, 'button[aria-label="Stop and transcribe"]')
      await expect.poll(() => stt.requests()).toBe(2)
      await expect.poll(() => foreground()).toBe(target.hwnd)
      await expect.poll(() => target.value()).toBe('stopped with the mouse')

      // 3. Escape cancels
      await focusTarget(target)
      pressKeys(VK.MEDIA_STOP)
      await expect(stop).toBeVisible()
      await overlay.waitForTimeout(1200)
      expect(await launched.app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Escape'))).toBe(true)
      pressKeys(VK.ESCAPE)
      await expect(stop).toHaveCount(0)
      await overlay.waitForTimeout(800)
      expect(stt.requests()).toBe(2)
    } finally {
      await target.close()
      await clipboard.restore()
      await closeApp(launched)
      await stt.close()
    }
  })
})
