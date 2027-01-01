import { test, expect } from '@playwright/test'
import type { Page } from 'playwright'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { launchApp, closeApp, openSettingsWindow, openTab, overlayPage, type LaunchedApp, type SeedRecording } from './helpers'

// The biggest text in the smallest windows: everything can be read and reached.
const SHOTS = process.env['UI_SHOTS']
const shot = async (page: Page, name: string): Promise<void> => {
  if (!SHOTS) return
  await page.waitForTimeout(300) // fades
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

const RECORDINGS: SeedRecording[] = [
  { id: 'r1', timestamp: Date.now(), duration: 14, status: 'completed', provider: 'openai', transcription: 'Hi Sam, the draft is ready. Could you read the second part today and tell me what is unclear?' },
  { id: 'r2', timestamp: Date.now() - 60_000, duration: 6, status: 'failed', provider: 'openai', error: 'OpenAI API error 401' }
].map((r) => ({ filename: `${r.id}.webm`, filepath: `${r.id}.webm`, size: 48_000, ...r }) as SeedRecording)

const SETTINGS = {
  cleanupEnabled: true, aiProvider: 'local', providerChain: ['openai', 'selfhosted', 'groq'],
  openaiApiKey: 'example', groqApiKey: 'example', openaiBaseUrl: 'http://127.0.0.1:9/v1', dictationHotkey: 'Ctrl+Shift+Space',
  cleanupTemplates: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `Style number ${i + 1}`, prompt: 'x' }))
}

/** Words and controls that are cut off at the side, or cut off below where nothing scrolls. An ellipsis is meant. */
function cutOff(): string[] {
  const found = new Set<string>()
  for (const el of document.querySelectorAll<HTMLElement>('#root *')) {
    const control = /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)
    const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())
    if (!control && !words) continue
    const style = getComputedStyle(el)
    const range = document.createRange()
    range.selectNodeContents(el)
    const box = control ? el.getBoundingClientRect() : range.getBoundingClientRect()
    if (!box.width || !box.height || style.visibility === 'hidden' || style.clip === 'rect(0px, 0px, 0px, 0px)') continue
    const what = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50)}"`
    if (control && el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) found.add(`${what}: words wider than the button`)
    if (box.right > innerWidth + 1 || box.left < -1) found.add(`${what}: outside the window`)
    let canScroll = false
    for (let up: HTMLElement | null = words && !control ? el : el.parentElement; up; up = up.parentElement) {
      const s = getComputedStyle(up)
      if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none') break
      const r = up.getBoundingClientRect()
      if (s.overflowX !== 'visible' && (box.right > r.right + 1.5 || box.left < r.left - 1.5)) found.add(`${what}: cut off at the side`)
      if (/auto|scroll/.test(s.overflowY)) canScroll = true
      else if (s.overflowY === 'hidden' && !canScroll && (box.bottom > r.bottom + 1.5 || box.top < r.top - 1.5)) found.add(`${what}: cut off, and nothing scrolls`)
    }
  }
  // Words or controls on top of each other.
  const scroller = (el: Element): Element | null => {
    let up = el.parentElement
    while (up && !/auto|scroll|hidden/.test(getComputedStyle(up).overflowY)) up = up.parentElement
    return up
  }
  const things = [...document.querySelectorAll<HTMLElement>('#root *')]
    .filter((el) => /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
    .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest('[role="menu"]'))
    .map((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return { el, in: scroller(el), rects: /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || getComputedStyle(el).textOverflow === 'ellipsis' ? [el.getBoundingClientRect()] : [...range.getClientRects()] }
    })
  things.forEach((a, i) => things.slice(i + 1).forEach((b) => {
    if (a.in !== b.in || a.el.contains(b.el) || b.el.contains(a.el)) return
    if (a.rects.some((r) => b.rects.some((q) => Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 4))) {
      found.add(`"${(a.el.textContent || a.el.getAttribute('aria-label') || '').slice(0, 30)}" and "${(b.el.textContent || b.el.getAttribute('aria-label') || '').slice(0, 30)}" on top of each other`)
    }
  }))
  // Something in it is wider than the box: it can push the whole window to the side.
  for (const box of document.querySelectorAll<HTMLElement>('html, body, #root, #root *')) {
    const s = getComputedStyle(box)
    if (s.overflowX === 'visible' || s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' || /^(INPUT|TEXTAREA|SELECT)$/.test(box.tagName) || box.clientWidth < 2) continue
    if (box.scrollWidth > box.clientWidth + 2) found.add(`${box.tagName.toLowerCase()} "${(box.textContent ?? '').trim().slice(0, 40)}": ${box.scrollWidth - box.clientWidth} px wider than its box`)
  }
  return [...found]
}

const size = (l: LaunchedApp, url: string, width: number, height: number): Promise<void> =>
  l.app.evaluate(({ BrowserWindow }, [u, w, h]) => {
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(u as string))!.setSize(w as number, h as number)
  }, [url, width, height] as const)

/** Every item of an open menu can be brought into view, and the menu ends inside the window. */
async function menuWorks(page: Page, menu: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const box = document.querySelector<HTMLElement>(selector)!
    const bad: string[] = []
    const r = box.getBoundingClientRect()
    if (r.left < -1 || r.right > innerWidth + 1) bad.push(`menu from ${r.left} to ${r.right} of ${innerWidth}`)
    for (const item of box.querySelectorAll<HTMLElement>('[role="menuitem"]')) {
      item.focus()
      item.scrollIntoView({ block: 'nearest' })
      const b = item.getBoundingClientRect()
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      if (!at || !(item === at || item.contains(at))) bad.push(`"${item.textContent}" cannot be reached`)
    }
    return bad
  }, menu)
}

const TABS = ['General', 'Providers', 'Audio', 'Hotkeys', 'AI text', 'Snippets', 'Recordings', 'Privacy', 'Usage', 'Updates']

// The theme changes no sizes, so both are only needed for pictures.
for (const theme of SHOTS ? ['dark', 'light'] : ['dark']) for (const textSize of [100, 140]) {
  test(`nothing is cut off in the smallest windows, ${theme}, ${textSize} %`, async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'whisperio-e2e-'))
    mkdirSync(join(userDataDir, 'recordings'))
    const files = RECORDINGS.map((r) => ({ ...r, filepath: join(userDataDir, 'recordings', r.filename) }))
    for (const f of files) writeFileSync(f.filepath, Buffer.alloc(f.size)) // "Transcribe again" needs the audio
    const l = await launchApp({ userDataDir, args: [`--force-device-scale-factor=${SHOTS ? 2 : 1}`, '--use-fake-device-for-media-stream'], settings: { ...SETTINGS, theme, textSize }, recordings: files })
    const bad: Record<string, string[]> = {}
    const look = async (page: Page, name: string): Promise<void> => {
      const found = await page.evaluate(cutOff)
      if (found.length) bad[name] = found
      await shot(page, `${name}-${theme}-${textSize}`)
    }
    try {
      const page = await openSettingsWindow(l.app)
      await size(l, 'settings.html', 660, 600)
      await page.getByRole('button', { name: 'General', exact: true }).waitFor()
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(660)
      for (const tab of TABS) {
        await openTab(page, tab)
        await page.waitForTimeout(250)
        await look(page, `settings-${tab.toLowerCase()}`)
        // Everything that opens, open.
        for (let n = 0; n < 15; n++) {
          const closed = page.locator('#root button[aria-expanded="false"]:not([aria-haspopup]):visible').first()
          if (!(await closed.count())) break
          await closed.click({ timeout: 2000 }).catch(() => {})
        }
        await page.waitForTimeout(200)
        for (let n = 1; n <= 14; n++) {
          const more = await page.evaluate((i) => {
            const el = [...document.querySelectorAll('div')].filter((d) => /auto|scroll/.test(getComputedStyle(d).overflowY) && d.scrollHeight > d.clientHeight + 4).sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0]
            if (!el) return false
            const before = el.scrollTop
            el.scrollTop = i * (el.clientHeight - 60)
            return el.scrollTop > before
          }, n)
          if (!more) break
          await look(page, `settings-${tab.toLowerCase()}-${n + 1}`)
        }
      }

      await page.evaluate(() => (window as unknown as { api: { recordings: { openWindow: () => void } } }).api.recordings.openWindow())
      const find = (): Page | undefined => l.app.windows().find((w) => w.url().includes('recordings.html'))
      await expect.poll(() => !!find()).toBe(true)
      const list = find()!
      await list.getByText('Hi Sam, the draft').first().waitFor()
      await size(l, 'recordings.html', 500, 400)
      await expect.poll(() => list.evaluate(() => innerWidth)).toBe(500)
      await look(list, 'recordings')
      await list.getByText('Hi Sam, the draft').first().click()
      await list.getByRole('button', { name: 'Clean up' }).waitFor()
      await look(list, 'recording')
      await list.getByRole('button', { name: 'Clean up' }).click()
      await shot(list, `menu-cleanup-${theme}-${textSize}`)
      bad['menu-cleanup'] = await menuWorks(list, '[data-testid="cleanup-menu"]')
      await list.getByRole('menuitem', { name: 'Custom instruction' }).click()
      await list.waitForTimeout(100)
      await shot(list, `menu-custom-${theme}-${textSize}`)
      await list.keyboard.press('Escape')
      const other = list.getByRole('button', { name: 'Transcribe again with another provider' })
      await other.click({ timeout: 5000 })
      await list.getByRole('menu').waitFor()
      await shot(list, `menu-engine-${theme}-${textSize}`)
      bad['menu-engine'] = await menuWorks(list, '[role="menu"]')
      await list.keyboard.press('Escape')

      const bar = await overlayPage(l.app)
      expect(await bar.evaluate(() => getComputedStyle(document.body).zoom)).toBe('1')
    } finally {
      await closeApp(l)
    }
    expect(Object.fromEntries(Object.entries(bad).filter(([, v]) => v.length))).toEqual({})
  })
}

for (const textSize of [100, 140]) test(`the apps with a tone can be read and reached with Tab, ${textSize} %`, async () => {
  const toneMap = { slack: 'casual', outlook: 'formal', cursor: 'technical' }
  const l = await launchApp({ settings: { ...SETTINGS, contextAwareTone: true, toneMap, textSize } })
  try {
    const page = await openSettingsWindow(l.app)
    await size(l, 'settings.html', 660, 600)
    await openTab(page, 'AI text')
    const names = page.getByLabel('App name substring')
    await expect(names).toHaveCount(3)
    expect(await names.evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth || e.clientWidth < 100).length)).toBe(0)
    await names.first().focus()
    for (const name of Object.keys(toneMap)) {
      await expect(page.locator('input:focus')).toHaveValue(name)
      for (let n = 0; n < 3; n++) await page.keyboard.press('Tab') // name, tone, Remove
    }
    expect(await names.evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value))).toEqual(Object.keys(toneMap))
  } finally {
    await closeApp(l)
  }
})

test('the theme of the system changes while the windows are open', async () => {
  const l = await launchApp({ settings: { ...SETTINGS, theme: 'system' }, recordings: RECORDINGS, args: [`--force-device-scale-factor=${SHOTS ? 2 : 1}`] })
  const system = (to: 'light' | 'dark'): Promise<void> => l.app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, to)
  try {
    const page = await openSettingsWindow(l.app)
    await page.getByRole('button', { name: 'General', exact: true }).waitFor()
    await page.evaluate(() => (window as unknown as { api: { recordings: { openWindow: () => void } } }).api.recordings.openWindow())
    const find = (): Page | undefined => l.app.windows().find((w) => w.url().includes('recordings.html'))
    await expect.poll(() => !!find()).toBe(true)
    const windows = { settings: page, recordings: find()! }
    for (const w of Object.values(windows)) await w.emulateMedia({ colorScheme: null }) // Playwright pretends a light system otherwise
    for (const to of ['light', 'dark', 'light'] as const) {
      await system(to)
      for (const [name, w] of Object.entries(windows)) {
        await expect.poll(() => w.evaluate(() => document.documentElement.dataset['theme'])).toBe(to)
        await shot(w, `system-${name}-${to}`)
      }
    }
  } finally {
    await closeApp(l)
  }
})
