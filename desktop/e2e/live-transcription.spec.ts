import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { clipboardGuard, launchApp, closeApp, openSettingsWindow, openTab } from './helpers'
import {
  VK, cli, desktopE2eEnabled, focusTarget, launchTarget, overlayPage, pressKeys, startMockStt,
  sttSettings
} from './desktopHarness'

/** 16 kHz mono WAV: 3.5 s of tone, 2 s of silence, repeated — "sentences with pauses". */
function writeSpeechWav(path: string): void {
  const rate = 16000
  const pattern = [[3.5, 0.3], [2, 0]]
  const samples: number[] = []
  for (let n = 0; n < 8; n++) {
    for (const [seconds, gain] of pattern) {
      for (let i = 0; i < seconds * rate; i++) samples.push(Math.sin((2 * Math.PI * 330 * i) / rate) * gain)
    }
  }
  const buf = Buffer.alloc(44 + samples.length * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + samples.length * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(rate, 24)
  buf.writeUInt32LE(rate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2))
  writeFileSync(path, buf)
}

const dir = mkdtempSync(join(tmpdir(), 'whisperio-e2e-wav-'))
const wav = join(dir, 'speech.wav')
writeSpeechWav(wav)
const MIC_ARGS = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  `--use-file-for-fake-audio-capture=${wav}`
]
test.afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('the switch persists and follows the shortcut state', async () => {
  const launched = await launchApp()
  try {
    const page = await openSettingsWindow(launched.app)
    await openTab(page, 'Hotkeys')
    await page.getByText('Live transcription', { exact: true }).click()
    await expect
      .poll(async () =>
        ((await page.evaluate(() => window.api.settings.load())) as { liveTranscription: boolean })
          .liveTranscription)
      .toBe(true)
  } finally {
    await closeApp(launched)
  }
})

test('chunks are transcribed while the recording is still running', async () => {
  // empty results: exercises the chunking in the real app without typing anywhere
  const stt = await startMockStt('')
  const launched = await launchApp({
    settings: { ...sttSettings(stt), liveTranscription: true },
    args: MIC_ARGS
  })
  try {
    const overlay = await overlayPage(launched.app)
    await cli(launched.app, '--start')
    await expect(overlay.getByText('LIVE', { exact: true })).toBeVisible()
    await expect.poll(() => stt.requests(), { timeout: 20000 }).toBeGreaterThanOrEqual(2)
    await expect(overlay.getByRole('button', { name: 'Stop and transcribe' })).toBeVisible()
    await cli(launched.app, '--cancel')
    const sent = stt.requests()
    await overlay.waitForTimeout(7000)
    expect(stt.requests()).toBe(sent)
  } finally {
    await closeApp(launched)
    await stt.close()
  }
})

test.describe('real desktop input', () => {
  test.skip(!desktopE2eEnabled, 'set WHISPERIO_E2E_DESKTOP=1 on Windows (moves focus, pastes)')

  test('text appears while speaking, Escape keeps it, dictation can continue and send', async () => {
    const stt = await startMockStt('alpha')
    const launched = await launchApp({
      settings: { ...sttSettings(stt), liveTranscription: true },
      args: MIC_ARGS
    })
    const clipboard = await clipboardGuard(launched.app)
    const target = await launchTarget()
    try {
      const overlay = await overlayPage(launched.app)
      const stop = overlay.getByRole('button', { name: 'Stop and transcribe' })
      await focusTarget(target)
      await cli(launched.app, '--start')
      await expect.poll(() => target.value(), { timeout: 20000 }).toContain('alpha ')
      await expect(stop).toBeVisible()
      pressKeys(VK.ESCAPE)
      await expect(stop).toHaveCount(0)
      const kept = await target.value()
      await overlay.waitForTimeout(6000)
      expect(await target.value()).toBe(kept)

      // add more afterwards, then finish with "send"
      stt.setText('omega')
      await focusTarget(target)
      await cli(launched.app, '--start')
      await expect.poll(() => target.value(), { timeout: 20000 }).toContain('omega')
      await cli(launched.app, '--send')
      await expect.poll(() => target.enters(), { timeout: 20000 }).toBe(1)
      expect((await target.value()).startsWith(kept)).toBe(true)
    } finally {
      await target.close()
      await clipboard.restore()
      await closeApp(launched)
      await stt.close()
    }
  })
})
