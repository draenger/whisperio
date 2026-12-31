import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { join } from 'path'
import yaml from 'js-yaml'

/** Install-time code of active-win is not shipped. This only holds while nothing loads it at run time. */
describe('packages left out of the shipped app', () => {
  const { files } = yaml.load(readFileSync(join(__dirname, '../../.devops/electron-builder.yml'), 'utf8')) as { files: string[] }
  const left = ['tar', 'node-gyp', 'cacache', 'make-fetch-happen']

  it('are excluded from the release build', () => {
    for (const name of left) expect(files).toContain(`!node_modules/${name}/**`)
  })

  it.each(['darwin', 'linux', 'win32'])('are not needed to load active-win on %s', (platform) => {
    const file = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux'
    const out = execFileSync(process.execPath, ['-e', `
      // Only the JavaScript matters: the native part of another system cannot start here.
      require('module')._extensions['.node'] = (m) => { m.exports = {} }
      require('active-win/lib/${file}.js')
      console.log(Object.keys(require.cache).join('\\n'))
    `], { cwd: join(__dirname, '..'), encoding: 'utf8' })
    const loaded = new Set([...out.matchAll(/node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/g)].map((m) => m[1]))
    expect(loaded.has('active-win')).toBe(true)
    expect(left.filter((name) => loaded.has(name))).toEqual([])
  })
})
