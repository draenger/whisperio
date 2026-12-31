import { spawn } from 'child_process'
import { existsSync } from 'fs'

/** A virtual screen for one Playwright worker. Linux only; elsewhere, or without Xvfb, the shared one is used. */
export async function ownDisplay(worker: number): Promise<{ env: Record<string, string>; close: () => void }> {
  const none = { env: {}, close: () => {} }
  if (process.platform !== 'linux') return none
  const name = `:${150 + worker}`
  const server = spawn('Xvfb', [name, '-screen', '0', '1920x1600x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
  let failed = false
  server.on('error', () => { failed = true })
  server.on('exit', () => { failed = true })
  const socket = `/tmp/.X11-unix/X${name.slice(1)}`
  for (let i = 0; i < 100 && !failed; i++) {
    await new Promise((r) => setTimeout(r, 50))
    if (!failed && existsSync(socket)) return { env: { DISPLAY: name }, close: () => { server.kill() } }
  }
  server.kill()
  console.warn(`No own screen for worker ${worker}; the shared one is used.`)
  return none
}
