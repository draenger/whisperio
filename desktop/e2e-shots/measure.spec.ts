import { test } from '@playwright/test'
import { launchApp, closeApp, openSettingsWindow } from '../e2e/helpers'
import { emptyReport, savePart } from './output'

const RUNS = 5
const SAMPLE_MS = 10_000

test('start time, memory and idle CPU', async () => {
  const report = emptyReport()
  const starts: number[] = []
  const opens: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t0 = Date.now()
    const l = await launchApp({ args: ['--use-fake-device-for-media-stream'] })
    try {
      await (await l.app.firstWindow()).waitForLoadState('domcontentloaded')
      starts.push(Date.now() - t0)
      const t1 = Date.now()
      const page = await openSettingsWindow(l.app)
      await page.getByRole('button', { name: 'General', exact: true }).waitFor()
      opens.push(Date.now() - t1)
      if (i < RUNS - 1) continue
      const sample = (): Promise<{ memoryMb: number; cpuPercent: number }> =>
        l.app.evaluate(async ({ app }, ms) => {
          app.getAppMetrics() // CPU is measured since the previous call
          await new Promise((r) => setTimeout(r, ms))
          const all = app.getAppMetrics()
          return {
            memoryMb: Math.round(all.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024),
            cpuPercent: Math.round(all.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0) * 100) / 100
          }
        }, SAMPLE_MS)
      report.measures['idle-with-settings-open'] = await sample()
      await page.close()
      await new Promise((r) => setTimeout(r, 2000))
      report.measures['idle-in-tray'] = await sample()
    } finally {
      await closeApp(l)
    }
  }
  // The very first start: no settings file yet.
  const first = await launchApp()
  try {
    await first.app.firstWindow()
    await new Promise((r) => setTimeout(r, 1500))
    report.measures['first-run-opens-settings'] = first.app.windows().some((w) => w.url().includes('settings'))
  } finally {
    await closeApp(first)
  }
  const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]
  report.measures['start-ms'] = { median: median(starts), all: starts }
  report.measures['open-settings-ms'] = { median: median(opens), all: opens }
  savePart('measure', report)
})
