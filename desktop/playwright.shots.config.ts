import { defineConfig } from '@playwright/test'

// Takes screenshots and measurements of the real app (npm run shots). This is
// not a test gate: a state that cannot be reached is written to index.json as
// missing instead of failing the run. The click tests live in e2e/.
//
// Screenshots run side by side (every app has its own profile). Measurements
// wait until those are done, because a busy machine would distort them.
export default defineConfig({
  testDir: 'e2e-shots',
  globalSetup: './e2e-shots/output.ts',
  fullyParallel: true,
  workers: Number(process.env['SHOTS_WORKERS'] ?? 4),
  retries: 0,
  timeout: 120_000,
  reporter: [['list']],
  projects: [
    { name: 'shots', testMatch: 'shots.spec.ts' },
    { name: 'measure', testMatch: 'measure.spec.ts', dependencies: ['shots'] }
  ]
})
