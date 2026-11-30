import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './helpers'
import { FAKE_MIC_ARGS, cli, overlayPage, startMockStt, sttSettings } from './desktopHarness'

test('every monitor shows the live overlay with the real microphone and the keys', async () => {
  const stt = await startMockStt('')
  const launched = await launchApp({ settings: sttSettings(stt), args: FAKE_MIC_ARGS })
  try {
    await overlayPage(launched.app)
    await cli(launched.app, '--start')
    const displays = await launched.app.evaluate(({ screen }) =>
      screen.getAllDisplays().map((d) => d.workArea))
    const pages = launched.app.windows().filter((w) => w.url().includes('overlay.html'))
    expect(pages).toHaveLength(displays.length)

    const names: string[] = []
    for (const [i, page] of pages.entries()) {
      // the name arrives once the recording window reports its live device
      await expect(page.getByTestId('overlay-source')).toContainText(/fake/i)
      names.push((await page.getByTestId('overlay-source').textContent()) ?? '')
      await expect(page.getByTestId('overlay-keys')).toContainText('Finish: Ctrl+Shift+Space')
      await expect(page.getByTestId('overlay-keys')).toContainText('Cancel: Esc')
      await page.screenshot({ path: `test-results/overlay-screen-${i + 1}.png` })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
    // Chromium's fake device, never the old hard-coded "System Default"
    expect(new Set(names).size).toBe(1)
    expect(names[0]).toMatch(/fake/i)

    const windows = await launched.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((w) => w.webContents.getURL().includes('overlay.html'))
        .map((w) => ({ visible: w.isVisible(), bounds: w.getBounds() })))
    console.log('displays', JSON.stringify(displays), 'overlays', JSON.stringify(windows))
    for (const area of displays) {
      const onThis = windows.filter(({ visible, bounds: b }) => {
        const cx = b.x + b.width / 2
        const cy = b.y + b.height / 2
        return visible && cx > area.x && cx < area.x + area.width && cy > area.y && cy < area.y + area.height
      })
      expect(onThis, `overlay on display at ${area.x},${area.y}`).toHaveLength(1)
    }
    await cli(launched.app, '--cancel')
  } finally {
    await closeApp(launched)
    await stt.close()
  }
})
