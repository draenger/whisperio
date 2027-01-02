import { readFileSync } from 'fs'
import { resolve } from 'path'
import { expect, it } from 'vitest'

const script = readFileSync(resolve(__dirname, '../build/installer.nsh'), 'utf8').split(/\r?\n/).filter((line) => !line.trim().startsWith(';')).join('\n')

it('keeps nothing in $R9, because every check of a flag in electron-builder writes over it', () => {
  const generator = readFileSync(resolve(__dirname, '../node_modules/app-builder-lib/out/targets/nsis/nsisScriptGenerator.js'), 'utf8')
  expect(generator).toContain('TestParameter} $R9') // otherwise this rule can go
  expect(script).not.toContain('$R9')
})

it('starts no program: with an installation for all accounts it would run as an administrator', () => {
  expect(script).not.toMatch(/^\s*(Exec|ExecWait|ExecShell)\b/m)
})
