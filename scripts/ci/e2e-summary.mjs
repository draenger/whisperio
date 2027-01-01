// Names the click tests that were skipped, failed or passed only at the second try.
//   node scripts/ci/e2e-summary.mjs <results of Playwright's json reporter>
import { appendFileSync, readFileSync } from 'node:fs'

const results = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const found = { expected: [], skipped: [], flaky: [], unexpected: [] }
const walk = (suite, path) => {
  const here = suite.title ? [...path, suite.title] : path
  for (const spec of suite.specs ?? []) for (const test of spec.tests) found[test.status]?.push([...here, spec.title].join(' > '))
  for (const inner of suite.suites ?? []) walk(inner, here)
}
for (const suite of results.suites) walk(suite, [])

const lines = [`Click tests: ${found.expected.length} passed, ${found.skipped.length} skipped, ${found.flaky.length} only at the second try, ${found.unexpected.length} failed`]
for (const [status, title] of [['skipped', 'Skipped'], ['flaky', 'Only at the second try'], ['unexpected', 'Failed']]) {
  for (const name of found[status]) lines.push(`- ${title}: ${name}`)
}
for (const error of results.errors ?? []) lines.push(`- Error outside a test: ${String(error.message).split('\n')[0]}`)
console.log(lines.join('\n'))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
if (!Object.values(found).flat().length) {
  console.error('No test ran.')
  process.exit(1)
}
