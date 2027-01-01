import { test, expect } from '@playwright/test'
import { launchApp, closeApp, overlayPage } from './helpers'

// The bar lives in a fixed 420 x 100 window: whatever does not fit is cut off without a word.
const NAME = 'Microphone Array (Intel Smart Sound Technology for Digital Microphones)'
const CASES = [
  { name: 'short', sourceName: 'Yeti Nano', stopHotkey: 'F9' },
  { name: 'long', sourceName: NAME, stopHotkey: 'Ctrl+Alt+Shift+Backspace', hold: true, sends: true }
]

for (const scale of [1, 1.5]) {
  test(`name, keys and Stop fit on the bar at ${scale * 100} %`, async () => {
    const l = await launchApp({ args: [`--force-device-scale-factor=${scale}`] })
    try {
      const bar = await overlayPage(l.app)
      await bar.waitForLoadState('load')
      const [ratio, width] = await bar.evaluate(() => [devicePixelRatio, innerWidth])
      expect(ratio).toBe(scale)
      // At 150 % the edges go to whole pixels, so on some screens the window is 1 or 2 wider. Never narrower.
      expect(width).toBeGreaterThanOrEqual(420)
      expect(width).toBeLessThanOrEqual(scale === 1 ? 420 : 422)
      for (const [i, info] of CASES.entries()) {
        for (const state of ['recording', 'command']) {
          await l.app.evaluate(({ BrowserWindow }, [s, o]) => {
            const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay'))!
            win.showInactive()
            win.webContents.send('dictation:state-changed', s)
            win.webContents.send('dictation:overlay-info', o)
            win.webContents.send('dictation:mic-live', true)
          }, [state, { ...info, sessionId: 1000 + i, recordingType: 'input', canCancel: true }] as const)
          await expect(bar.getByTestId('overlay-hint')).toContainText(info.stopHotkey)
          const boxes = await bar.evaluate(() => {
            const cancel = document.querySelector('[data-testid="overlay-hint"]')!.lastElementChild as HTMLElement
            const all = ['overlay-pill', 'overlay-stop', 'overlay-hint'].map((id) => document.querySelector(`[data-testid="${id}"]`)!)
            return {
              boxes: [...all, cancel].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom] }),
              cancelCut: cancel.scrollWidth > Math.ceil(cancel.getBoundingClientRect().width),
              stop: document.querySelector('[data-testid="overlay-stop"]')!.getBoundingClientRect().width
            }
          })
          // At 150 % the layout ends up a millionth of a pixel off.
          expect(boxes.boxes.flat().every((n) => n > -0.5), `${info.name} ${state}: ${JSON.stringify(boxes)}`).toBe(true)
          expect(boxes.cancelCut).toBe(false)
          expect(boxes.stop).toBeGreaterThanOrEqual(24)
        }
      }
      await expect(bar.getByTestId('overlay-hint')).toContainText('Esc to cancel')
    } finally {
      await closeApp(l)
    }
  })
}

test('a conversation of more than ten hours, its pause, and the end after silence fit on the bar', async () => {
  const l = await launchApp()
  try {
    const bar = await overlayPage(l.app)
    await bar.waitForLoadState('load')
    await bar.clock.install()
    const send = (channel: string, value: unknown): Promise<void> => l.app.evaluate(({ BrowserWindow }, [c, v]) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay'))!
      win.showInactive()
      win.webContents.send(c as string, v)
    }, [channel, value] as const)
    const fits = async (text: string): Promise<void> => {
      const words = bar.getByText(text, { exact: false }).first()
      await expect(words).toBeVisible()
      expect(await words.evaluate((e) => e.scrollWidth <= Math.ceil(e.getBoundingClientRect().width)), text).toBe(true)
      const edges = await bar.evaluate(() => ['overlay-pill', 'overlay-stop'].flatMap((id) => {
        const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect()
        return r ? [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom] : []
      }))
      expect(edges.every((n) => n > -0.5), `${text}: ${edges}`).toBe(true)
    }
    await send('dictation:state-changed', 'recording')
    await send('dictation:overlay-info', { sourceName: NAME, stopHotkey: 'F9', recordingType: 'input', conversation: true })
    await send('dictation:mic-live', true)
    await expect(bar.getByText('0:00')).toBeVisible()
    await bar.clock.fastForward(36_061_000)
    await fits('601:0')
    await send('dictation:overlay-info', { paused: true })
    await fits('Paused, nothing is recorded')
    await send('dictation:overlay-info', { paused: false, conversation: false, canCancel: true, endsIn: 2 })
    await fits('Silence: ends in 2 s')
    await send('dictation:overlay-info', { bySilence: true })
    await send('dictation:state-changed', 'transcribing')
    await fits('Silence. Transcribing...')
    await send('dictation:state-changed', 'idle')
    await send('dictation:undo-offer', 'rest')
    await expect(bar.getByText('The last words are not pasted')).toBeVisible()
    expect(await bar.getByTestId('overlay-undo').evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && e.scrollWidth <= Math.ceil(r.width) })).toBe(true)
    await send('dictation:undo-offer', false)
    await send('dictation:state-changed', 'transcribing')
    await send('dictation:overlay-info', { sourceName: NAME, stopHotkey: 'F9', recordingType: 'input', bySilence: true })
    await send('dictation:overlay-info', { enterLeftOut: true })
    await fits('You pressed nothing, so Enter is left out')
  } finally {
    await closeApp(l)
  }
})

test('the question, Cancel, and the choices after a failed dictation fit on the bar', async () => {
  const l = await launchApp()
  try {
    const bar = await overlayPage(l.app)
    await bar.waitForLoadState('load')
    const send = (channel: string, value: unknown): Promise<void> => l.app.evaluate(({ BrowserWindow }, [c, v]) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay'))!
      win.showInactive()
      win.webContents.send(c as string, v)
    }, [channel, value] as const)
    const fits = (id: string): Promise<boolean> => bar.evaluate((testId) => {
      const pill = document.querySelector(`[data-testid="${testId}"]`)!
      const outer = pill.getBoundingClientRect()
      const inside = [...pill.querySelectorAll('button, [role="status"]')].every((e) => {
        const r = e.getBoundingClientRect()
        return r.left >= outer.left && r.right <= outer.right && e.scrollWidth <= Math.ceil(r.width)
      })
      return inside && outer.left >= 0 && outer.right <= innerWidth && outer.top >= 0
    }, id)

    // The page listens only once it is drawn; what is sent before that is lost.
    await expect(async () => {
      await send('dictation:state-changed', 'transcribing')
      await send('dictation:overlay-info', { sourceName: NAME, stopHotkey: 'F9', recordingType: 'input' })
      await expect(bar.getByText('Cancel')).toBeVisible({ timeout: 500 })
    }).toPass({ timeout: 10_000 })
    expect(await fits('overlay-pill')).toBe(true)
    await send('dictation:overlay-info', { notice: 'Still transcribing. Press again to cancel.' })
    await expect(bar.getByText('Press again')).toBeVisible()
    expect(await fits('overlay-pill')).toBe(true)

    await send('dictation:state-changed', 'idle')
    await send('dictation:unsaved', 12)
    await expect(bar.getByText('12 not transcribed')).toBeVisible()
    expect(await fits('overlay-unsaved')).toBe(true)
    await send('dictation:waiting-why', 'No speech to text at the address of your server')
    await send('dictation:bar-key', 'Ctrl+Alt+Enter')
    await expect(bar.getByText('No speech to text')).toBeVisible()
    await expect(bar.getByText('Ctrl+Alt+Enter to choose')).toBeVisible()
    expect(await fits('overlay-unsaved')).toBe(true)
    await send('dictation:choose', null)
    await expect(bar.getByText('Tab to move')).toBeVisible()
    expect(await fits('overlay-unsaved')).toBe(true)
    expect(await bar.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid')
    await send('dictation:undo-offer', true)
    await expect(bar.getByText('Ctrl+Alt+Enter does the same')).toBeVisible()
    expect(await fits('overlay-undo')).toBe(true)
    await send('dictation:needs-setup', true)
    await expect(bar.getByText('Open Settings')).toBeVisible()
    expect(await fits('overlay-setup')).toBe(true)
  } finally {
    await closeApp(l)
  }
})
