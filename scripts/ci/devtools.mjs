// The little of the DevTools protocol that the trials need. Playwright cannot start the packaged app, because its
// Electron fuses refuse --inspect; the windows can still be reached through --remote-debugging-port.

async function connect(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('The window did not accept the connection'))
  })
  const waiting = new Map()
  let last = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  }
  const lost = new Promise((resolve) => { socket.onclose = () => resolve({ error: { message: 'The connection was closed' } }) })
  return {
    close: () => socket.close(),
    async send(method, params = {}, timeout = 30_000) {
      const id = ++last
      const answer = new Promise((resolve) => waiting.set(id, resolve))
      let timer
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ error: { message: `No answer in ${timeout} ms` } }), timeout) })
      socket.send(JSON.stringify({ id, method, params }))
      const message = await Promise.race([answer, lost, late])
      clearTimeout(timer)
      if (message.error) throw new Error(`${method}: ${message.error.message}`)
      return message.result
    }
  }
}

const ask = async (port, path) => (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) })).json()

/** Whether the program listens already. */
export const answers = (port) => ask(port, '/json/version').then(() => true, () => false)

/** The window whose address contains `part`, or null. */
export async function findWindow(port, part) {
  const target = (await ask(port, '/json/list').catch(() => [])).find((t) => t.type === 'page' && t.url.includes(part))
  return target ? connect(target.webSocketDebuggerUrl) : null
}

/** Runs `expression` in the window and gives its value, also of a promise. */
export async function evaluate(window, expression) {
  const { result, exceptionDetails } = await window.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

export async function screenshot(window) {
  return Buffer.from((await window.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')
}

/** Asks the whole app to close, the way "Quit" does. */
export async function closeApp(port) {
  const browser = await connect((await ask(port, '/json/version')).webSocketDebuggerUrl)
  await browser.send('Browser.close', {}, 5000).catch(() => {})
  browser.close()
}
