import { test } from '@playwright/test'
import type { Page } from 'playwright'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { launchApp, closeApp, openSettingsWindow, openTab, type LaunchedApp, type SeedRecording, overlayPage } from '../e2e/helpers'
import { auditPage } from './audit'
import { isBlankPng } from './png'
import { ownDisplay } from './display'
import { OUT, emptyReport, savePart } from './output'

// Screenshots of every screen plus a few measurements, always the same set, so
// two versions can be compared side by side:
//   xvfb-run -a -s "-screen 0 1920x1600x24" npm run shots
// Output: shots/<SHOTS_LABEL or "current">/*.png and index.json. Sample data
// only; every launch has its own temporary profile. SHOTS_WORKERS sets how many
// apps run at once (4 by default).

const THEMES = ['dark', 'light'] as const
const SCALES = [1, 1.5] as const
const TABS = ['General', 'Providers', 'Audio', 'Hotkeys', 'Sync', 'Recordings', 'Privacy', 'Usage', 'Updates']

// Apps on one screen share the clipboard and the keyboard focus, so text pasted by one could land in another.
const display = { env: {} as Record<string, string>, close: () => {} }
test.beforeAll(async ({}, info) => { Object.assign(display, await ownDisplay(info.parallelIndex)) })
test.afterAll(() => display.close())

let report = emptyReport()
test.beforeEach(() => { report = emptyReport() })
test.afterEach(({}, info) => savePart(info.titlePath.slice(1).join(' '), report))

const DAY = 24 * 60 * 60 * 1000
const noon = (daysAgo: number): number => new Date(new Date().setHours(12, 0, 0, 0) - daysAgo * DAY).getTime()
const RECORDINGS: SeedRecording[] = [
  { id: 'r1', timestamp: noon(0), duration: 14, status: 'completed', provider: 'openai', transcription: 'Hi Sam, the draft is ready. Could you read the second part today and tell me what is unclear?' },
  { id: 'r2', timestamp: noon(0) - 60_000, duration: 6, status: 'failed', provider: 'openai', error: 'OpenAI API error 401' },
  { id: 'r3', timestamp: noon(1), duration: 95, status: 'completed', provider: 'selfhosted', transcription: 'Zażółć gęślą jaźń. A longer note about the garden: water the tomatoes in the evening, not at noon, and move the basil to the window because it needs more light than it gets now.' },
  { id: 'r4', timestamp: noon(1) - 60_000, duration: 3, status: 'pending', provider: 'groq' }
].map((r) => ({ filename: `${r.id}.webm`, filepath: `${r.id}.webm`, size: 48_000, ...r }) as SeedRecording)

const month = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
const bucket = (requests: number, audioSeconds: number, estimatedCostUsd: number): Record<string, never> =>
  ({ [month]: { requests, inputTokens: 0, outputTokens: 0, audioSeconds, estimatedCostUsd, credits: 0 } }) as never
const USAGE = { openai: bucket(42, 1260, 0.13), selfhosted: bucket(18, 640, 0) }

async function shot(page: Page, name: string, opts: { audit?: boolean; transparent?: boolean } = {}): Promise<void> {
  // An empty picture is not a screenshot: try again, then let step() report it as missing.
  for (let attempt = 1; ; attempt++) {
    await page.waitForTimeout(350) // let 120-200 ms fades finish
    if (!isBlankPng(await page.screenshot({ path: join(OUT, `${name}.png`), omitBackground: opts.transparent }))) break
    if (attempt === 3) throw new Error(`${name}.png is blank`)
  }
  report.shots.push(name)
  if (opts.audit) report.audits[name] = await page.evaluate(auditPage)
}

/** Runs one step; a state that cannot be reached is recorded, not fatal. */
async function step(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (err) {
    report.missing.push({ name, reason: (err instanceof Error ? err.message : String(err)).split('\n')[0] })
  }
}

/** Records desktop notifications instead of showing them (a screenshot cannot hold them). */
async function captureNotifications(l: LaunchedApp): Promise<void> {
  await l.app.evaluate(({ Notification }) => {
    const seen: { title: string; body: string }[] = []
    ;(globalThis as unknown as { __seen: typeof seen }).__seen = seen
    Notification.isSupported = () => true
    Notification.prototype.show = function (this: Electron.Notification) { seen.push({ title: this.title, body: this.body }) }
  })
}
const readNotifications = (l: LaunchedApp): Promise<unknown[]> =>
  l.app.evaluate(() => (globalThis as unknown as { __seen: unknown[] }).__seen)

/** Same path as running `Whisperio --toggle` while the app is open. */
const control = (l: LaunchedApp, flag: string): Promise<void> =>
  l.app.evaluate(({ app }, f) => { app.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)

/** Scrolls the content area down one view at a time and takes a shot of each. */
async function scrolled(page: Page, name: string): Promise<void> {
  const scroll = (index: number): Promise<boolean> =>
    page.evaluate((i) => {
      const el = Array.from(document.querySelectorAll('div')).find((d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight + 4)
      if (!el) return false
      el.scrollTop = i * (el.clientHeight - 60)
      return i === 0 || el.scrollTop >= (i - 1) * (el.clientHeight - 60) + 8
    }, index)
  await scroll(0)
  await shot(page, name, { audit: true })
  for (let i = 1; i < 8 && (await scroll(i)); i++) await shot(page, `${name}-${i + 1}`)
}

for (const theme of THEMES) {
  for (const scale of SCALES) {
    test(`settings ${theme} ${scale * 100}%`, async () => {
      const suffix = `${theme}-${scale * 100}`
      const l = await launchApp({ env: display.env,
        args: [`--force-device-scale-factor=${scale}`, '--use-fake-device-for-media-stream'],
        settings: { theme, providerChain: ['openai', 'selfhosted', 'groq'], dictationHotkey: 'Ctrl+Shift+Space' },
        recordings: RECORDINGS,
        usage: USAGE as never
      })
      try {
        const page = await openSettingsWindow(l.app)
        await page.getByRole('button', { name: 'General', exact: true }).waitFor()
        for (const tab of TABS) {
          await step(`settings-${tab.toLowerCase()}-${suffix}`, async () => {
            await openTab(page, tab)
            await page.mouse.move(0, 0)
            await scrolled(page, `settings-${tab.toLowerCase()}-${suffix}`)
          })
        }
        await step(`recordings-detail-${suffix}`, async () => {
          await openTab(page, 'Recordings')
          await page.getByText('Hi Sam, the draft').first().click()
          await shot(page, `recordings-detail-${suffix}`, { audit: true })
          await page.getByRole('button', { name: 'Clean up' }).click()
          await shot(page, `recordings-cleanup-menu-${suffix}`)
          await page.getByRole('button', { name: 'Recordings' }).last().click()
        })
        await step(`recordings-failed-${suffix}`, async () => {
          await openTab(page, 'General')
          await openTab(page, 'Recordings')
          await page.getByText('OpenAI did not accept the API key').first().click()
          await shot(page, `recordings-failed-${suffix}`, { audit: true })
        })
        await step(`recordings-search-${suffix}`, async () => {
          await openTab(page, 'General')
          await openTab(page, 'Recordings')
          await page.getByLabel('Search transcripts').fill('garden')
          await page.waitForTimeout(600)
          await shot(page, `recordings-search-${suffix}`, { audit: true })
          await page.getByLabel('Search transcripts').fill('nothing like this')
          await page.waitForTimeout(600)
          await shot(page, `recordings-search-none-${suffix}`)
        })
        await step(`privacy-dialog-${suffix}`, async () => {
          await openTab(page, 'Privacy')
          await page.getByRole('button', { name: 'Erase all history' }).click()
          await shot(page, `privacy-dialog-${suffix}`, { audit: true })
        })
      } finally {
        await closeApp(l)
      }
    })
  }

  test(`first run ${theme}`, async () => {
    // Nothing saved yet except the theme: what a new user sees.
    const l = await launchApp({ env: display.env, args: ['--use-fake-device-for-media-stream'], settings: { theme } })
    try {
      await l.app.evaluate(() => new Promise((r) => setTimeout(r, 2500)))
      report.measures[`first-run-opens-a-window-${theme}`] = l.app.windows().some((w) => w.url().includes('settings.html'))
      const page = await openSettingsWindow(l.app)
      await page.getByRole('button', { name: 'General', exact: true }).waitFor()
      await shot(page, `first-run-${theme}`, { audit: true })
      await openTab(page, 'Recordings')
      await shot(page, `recordings-empty-${theme}`, { audit: true })
      await openTab(page, 'Usage')
      await shot(page, `usage-empty-${theme}`)
      if (theme === 'dark') {
        await openTab(page, 'General')
        report.measures['keyboard'] = await page.evaluate(() => {
          const focusable = (el: Element): boolean => (el as HTMLElement).tabIndex >= 0 && getComputedStyle(el).display !== 'none'
          const switches = Array.from(document.querySelectorAll('input[type=checkbox], [role=switch]'))
          return { switches: switches.length, switchesReachableByKeyboard: switches.filter(focusable).length }
        })
        await page.locator('body').press('Tab')
        for (let i = 0; i < 18; i++) await page.keyboard.press('Tab')
        await shot(page, 'keyboard-focus-dark')
      }
    } finally {
      await closeApp(l)
    }
  })
}

test.describe('recording bar', () => {
  let server: Server
  let release: () => void = () => {}

  test.beforeEach(async () => {
    server = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        release = () => {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ text: 'Sample text.' }))
        }
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  })
  test.afterEach(() => { server.closeAllConnections(); server.close() })

  for (const scale of SCALES) {
    test(`states ${scale * 100}%`, async () => {
      const s = scale * 100
      const l = await launchApp({ env: display.env,
        args: [`--force-device-scale-factor=${scale}`, '--use-fake-device-for-media-stream'],
        settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
      })
      try {
        const bar = await overlayPage(l.app)
        await bar.waitForLoadState('domcontentloaded')
        const send = (state: string): Promise<void> =>
          l.app.evaluate(({ BrowserWindow }, st) => { 
            for (const w of BrowserWindow.getAllWindows()) {
              if (st !== 'idle') w.showInactive() // a hidden window cannot be photographed
              w.webContents.send('dictation:state-changed', st)
              w.webContents.send('dictation:mic-live', st !== 'idle')
            }
          }, state)

        await step(`bar-recording-${s}`, async () => {
          await control(l, '--toggle')
          await bar.waitForTimeout(1500)
          await shot(bar, `bar-recording-${s}`, { transparent: true })
          await bar.mouse.move(210, 80)
          await shot(bar, `bar-recording-hover-${s}`, { transparent: true })
          await bar.mouse.move(0, 0)
        })
        await step(`bar-transcribing-${s}`, async () => {
          await control(l, '--toggle')
          await bar.waitForTimeout(1200)
          await shot(bar, `bar-transcribing-${s}`, { transparent: true })
          release()
          await bar.waitForTimeout(3000) // paste, then the confirmation goes away
        })
        await step(`bar-command-${s}`, async () => {
          await send('command')
          await shot(bar, `bar-command-${s}`, { transparent: true })
          await send('idle')
        })
        if (scale === 1) {
          await step('bar-timer-after-a-minute', async () => {
            // A fake clock, so nobody waits a minute. Command mode has the same timer as dictation.
            await bar.clock.install()
            await send('command')
            await bar.waitForFunction(() => /\d+:\d\d/.test(document.body.innerText))
            await bar.clock.runFor(62_000)
            report.measures['timer-after-62-s'] = (await bar.locator('body').innerText()).match(/\d+:\d\d/)?.[0] ?? null
            const timer = await bar.screenshot({ path: join(OUT, 'bar-timer-after-a-minute.png'), omitBackground: true })
            if (isBlankPng(timer)) throw new Error('bar-timer-after-a-minute.png is blank')
            report.shots.push('bar-timer-after-a-minute')
          })
        }
      } finally {
        await closeApp(l)
      }
    })
  }
})

test.describe('errors', () => {
  const cases: { name: string; args: string[]; settings: Record<string, unknown> }[] = [
    { name: 'no-key', args: ['--use-fake-device-for-media-stream'], settings: {} },
    { name: 'no-network', args: ['--use-fake-device-for-media-stream'], settings: { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:9/v1' } },
    // The machine that runs this has no sound card, so this is the real error.
    { name: 'no-microphone', args: [], settings: { providerChain: ['selfhosted'], openaiBaseUrl: 'http://127.0.0.1:9/v1' } }
  ]
  for (const c of cases) {
    test(c.name, async () => {
      const l = await launchApp({ env: display.env, args: c.args, settings: c.settings })
      try {
        await captureNotifications(l)
        await (await l.app.firstWindow()).waitForLoadState('domcontentloaded')
        await control(l, '--toggle')
        await new Promise((r) => setTimeout(r, 1800))
        const bar = await overlayPage(l.app)
        // Without a key or a microphone nothing records, so there is no bar: the notification is the evidence.
        if (c.name === 'no-network') {
          await step(`error-${c.name}-bar`, () => shot(bar, `error-${c.name}-bar`, { transparent: true }))
          await control(l, '--toggle')
        }
        await new Promise((r) => setTimeout(r, 4000))
        report.notifications[c.name] = await readNotifications(l)
        const page = await openSettingsWindow(l.app)
        await page.getByRole('button', { name: 'General', exact: true }).waitFor()
        await step(`error-${c.name}-settings`, () => shot(page, `error-${c.name}-settings`))
        await step(`error-${c.name}-usage`, async () => { await openTab(page, 'Usage'); await scrolled(page, `error-${c.name}-usage`) })
        await step(`error-${c.name}-recordings`, async () => { await openTab(page, 'Recordings'); await shot(page, `error-${c.name}-recordings`) })
      } finally {
        await closeApp(l)
      }
    })
  }
})
