import { test } from '@playwright/test'
import { readFileSync } from 'fs'
import { launchApp, closeApp, openSettingsWindow } from '../e2e/helpers'
import { emptyReport, savePart } from './output'

/** What could be switched off, to see how much it would save. Measuring only; the app ships without these. */
const VARIANTS = {
  'as-shipped': [],
  'gpu-in-main-process': ['--in-process-gpu'],
  'no-gpu': ['--disable-gpu']
}

function fairShare(pid: number): { pssMb: number; privateMb: number } | null {
  try {
    const kb = (key: string): number =>
      [...readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').matchAll(new RegExp(`^${key}:\\s+(\\d+)`, 'gm'))].reduce((sum, m) => sum + Number(m[1]), 0)
    return { pssMb: Math.round(kb('Pss') / 1024), privateMb: Math.round((kb('Private_Clean') + kb('Private_Dirty')) / 1024) }
  } catch {
    return null // not Linux
  }
}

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
  // Where the memory goes. The sum above counts shared pages once per process; on Linux
  // smaps_rollup gives each process its fair share (Pss) and what only it holds (Private).
  for (const [variant, args] of Object.entries(VARIANTS)) {
    const l = await launchApp({ args: ['--use-fake-device-for-media-stream', ...args] })
    try {
      await (await l.app.firstWindow()).waitForLoadState('domcontentloaded')
      await new Promise((r) => setTimeout(r, 4000))
      report.measures[`memory-by-process-${variant}`] = (await l.app.evaluate(({ app }) =>
        app.getAppMetrics().map((m) => ({ pid: m.pid, process: m.name ?? m.serviceName ?? m.type }))
      )).map((p) => ({ ...p, ...fairShare(p.pid) }))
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
