import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AuditResult } from './audit'

/** shots/<SHOTS_LABEL or "current">: generated, ignored by git. */
export const OUT = join(__dirname, '..', 'shots', process.env['SHOTS_LABEL'] ?? 'current')
const PARTS = join(OUT, 'parts')

export interface Report {
  shots: string[]
  missing: { name: string; reason: string }[]
  measures: Record<string, unknown>
  notifications: Record<string, unknown>
  audits: Record<string, AuditResult>
}
export const emptyReport = (): Report => ({ shots: [], missing: [], measures: {}, notifications: {}, audits: {} })

/** Tests run in several processes, so each test leaves its own part. */
export function savePart(name: string, report: Report): void {
  writeFileSync(join(PARTS, `${name.replace(/[^a-z0-9]+/gi, '-')}.json`), JSON.stringify(report))
}

/** Playwright global setup: start from an empty folder, join the parts at the end. */
export default function setup(): () => void {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(PARTS, { recursive: true })
  return () => {
    const all = emptyReport()
    for (const file of readdirSync(PARTS).sort()) {
      const part = JSON.parse(readFileSync(join(PARTS, file), 'utf-8')) as Report
      all.shots.push(...part.shots)
      all.missing.push(...part.missing)
      Object.assign(all.measures, part.measures)
      Object.assign(all.notifications, part.notifications)
      Object.assign(all.audits, part.audits)
    }
    rmSync(PARTS, { recursive: true, force: true })
    writeFileSync(join(OUT, 'index.json'), JSON.stringify({ platform: process.platform, ...all }, null, 2))
  }
}
