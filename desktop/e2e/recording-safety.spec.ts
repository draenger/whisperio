import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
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

test('starting the program again does not touch the recording in progress', async () => {
  // Clicking the icon or running "Whisperio --toggle" starts a second process for a moment.
  const l = await launchApp({ args: FAKE_MIC })
  const drafts = (): string[] => readdirSync(join(l.userDataDir, 'drafts')).filter((f) => f.endsWith('.part'))
  try {
    const page = await openSettingsWindow(l.app)
    await page.evaluate(() => window.api.conversation.start())
    const bar = l.app.windows().find((w) => w.url().includes('overlay'))!
    await bar.getByTestId('overlay-stop').waitFor()
    await bar.waitForTimeout(2000)
    const before = drafts()
    expect(before).toHaveLength(1)
    const exe = await l.app.evaluate(() => process.execPath)
    const second = spawnSync(exe, ['--no-sandbox', join(__dirname, '..')], {
      env: { ...process.env, WHISPERIO_USER_DATA_DIR: l.userDataDir }, timeout: 20_000
    })
    expect(second.error).toBeUndefined() // it closed by itself
    expect(drafts()).toEqual(before)
    expect(await page.evaluate(async () => (await window.api.recordings.list()).length)).toBe(0)
    await bar.getByTestId('overlay-stop').click()
    await expect.poll(() => page.evaluate(async () => (await window.api.recordings.list()).length)).toBe(1)
    expect(drafts()).toEqual([])
  } finally {
    await closeApp(l)
  }
})

/** Every address the whole browser process asked for, from Chromium's own network log. */
async function requestedHosts(l: LaunchedApp, log: string): Promise<string[]> {
  // The updater only runs in the packaged app, in a session of its own. Make the same one here and use it.
  await l.app.evaluate(({ session }) => session.fromPartition('electron-updater', { cache: false }).fetch('http://127.0.0.1:9/').then(() => {}, () => {}))
  await new Promise((r) => setTimeout(r, 6000))
  await l.app.close()
  const text = readFileSync(log, 'utf8')
  expect(text).toContain('"constants"') // the log really was written
  return [...new Set([...text.matchAll(/"url":"(?:https?|wss?):\/\/([^/"]+)/g)].map((m) => m[1]))].filter((host) => !host.startsWith('127.0.0.1'))
}

test('starting the app contacts nobody, the first time and the second', async () => {
  // Looks at the traffic, not at a setting: the spell checker was "off" and still fetched dictionaries.
  const dir = mkdtempSync(join(tmpdir(), 'whisperio-net-'))
  let l = await launchApp({ args: [`--log-net-log=${join(dir, '1.json')}`] })
  try {
    expect(await requestedHosts(l, join(dir, '1.json'))).toEqual([])
    l = await launchApp({ args: [`--log-net-log=${join(dir, '2.json')}`], userDataDir: l.userDataDir })
    await openSettingsWindow(l.app)
    expect(await requestedHosts(l, join(dir, '2.json'))).toEqual([])
  } finally {
    await closeApp(l)
    rmSync(dir, { recursive: true, force: true })
  }
})
