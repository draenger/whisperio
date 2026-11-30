// A stand-in for "the app the user dictates into": one window with a textarea
// that counts Enter presses. Runs as its own Electron process so Whisperio sees
// it as a foreign window.
const { app, BrowserWindow } = require('electron')

app.setPath('userData', process.env.TARGET_USER_DATA_DIR)

const title = process.env.TARGET_TITLE || 'Whisperio E2E Target'
const html = `<!doctype html><title>${title}</title>
<textarea id="t" style="width:95vw;height:85vh" autofocus></textarea>
<script>
  window.enters = 0
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.enters++ })
</script>`

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 520, height: 320, x: 80, y: 80, title })
  win.setMenu(null)
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
})
app.on('window-all-closed', () => app.quit())
