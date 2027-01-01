import { test, expect } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { launchApp, closeApp, overlayPage } from './helpers'

/** Files with sound in them, whatever their name is. */
const withAudio = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => { try { const all = readFileSync(file); return all.includes('OpusHead') || all.includes('WAVEfmt') } catch { return false } }) // Windows locks some files of Chromium

test('"Save recordings" is off and the provider fails: the recording waits on the bar, and is on disk only after Save', async () => {
  let fails = true
  const server = createServer((req, res) => {
    req.resume().on('end', () => {
      res.statusCode = fails ? 401 : 200
      res.end(JSON.stringify(fails ? {} : { text: 'Second try.' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const l = await launchApp({
    args: ['--use-fake-device-for-media-stream'],
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: false, restoreClipboard: false }
  })
  const cli = (flag: string): Promise<void> => l.app.evaluate(({ app }, f) => { app.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)
  try {
    const bar = await overlayPage(l.app)
    await bar.waitForLoadState('load')
    const dictate = async (): Promise<void> => {
      await cli('--start')
      await bar.getByTestId('overlay-stop').waitFor()
      await bar.waitForTimeout(1500)
      await cli('--stop')
    }
    await dictate()
    await expect(bar.getByText('Not transcribed')).toBeVisible()
    await dictate()
    await expect(bar.getByText('2 not transcribed')).toBeVisible()
    expect(withAudio(l.userDataDir)).toEqual([])

    fails = false
    await bar.getByText('Try again').click()
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Second try.')
    await expect(bar.getByText('Not transcribed')).toBeVisible()
    expect(withAudio(l.userDataDir)).toEqual([])

    await bar.getByText('Save', { exact: true }).click()
    await expect.poll(() => withAudio(l.userDataDir).length).toBe(1)
    await expect(bar.getByText('Not transcribed')).toBeHidden()
  } finally {
    await closeApp(l)
    await new Promise((r) => server.close(r))
  }
})

test('a dictation that is saved in Recordings and failed can be tried again on the bar', async () => {
  let fails = true
  const server = createServer((req, res) => {
    req.resume().on('end', () => {
      res.statusCode = fails ? 401 : 200
      res.end(JSON.stringify(fails ? {} : { text: 'Second try.' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const l = await launchApp({
    args: ['--use-fake-device-for-media-stream'],
    settings: { providerChain: ['selfhosted'], openaiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, saveRecordings: true, restoreClipboard: false }
  })
  const cli = (flag: string): Promise<void> => l.app.evaluate(({ app }, f) => { app.emit('second-instance', {}, ['Whisperio', f], '/') }, flag)
  try {
    const bar = await overlayPage(l.app)
    await bar.waitForLoadState('load')
    await cli('--start')
    await bar.getByTestId('overlay-stop').waitFor()
    await bar.waitForTimeout(1500)
    await cli('--stop')
    await expect(bar.getByText('Not transcribed')).toBeVisible()
    await expect(bar.getByText('Save', { exact: true })).toBeHidden()
    fails = false
    await bar.getByText('Try again').click()
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Second try.')
    await expect.poll(() => readFileSync(join(l.userDataDir, 'recordings', 'index.json'), 'utf8')).toContain('Second try.')

    // Escape and Undo, with the real recorder. The text is in the history a moment before it is pasted.
    await expect(bar.getByTestId('overlay-pill')).toBeHidden()
    await cli('--start')
    await bar.getByTestId('overlay-stop').waitFor()
    await bar.waitForTimeout(2600)
    await cli('--cancel')
    await bar.getByText('Undo').click()
    await expect.poll(() => (readFileSync(join(l.userDataDir, 'recordings', 'index.json'), 'utf8').match(/Second try\./g) ?? []).length).toBe(2)
  } finally {
    await closeApp(l)
    await new Promise((r) => server.close(r))
  }
})
