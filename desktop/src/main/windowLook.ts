import { nativeTheme } from 'electron'
import { loadSettings } from './settingsManager'

/** --wsp-bg in docs/design/tokens.css. */
const BACKGROUND = { dark: '#070d15', light: '#f6f8fa' }

/**
 * The colour of a new window until its page is drawn, and the theme for the page's first picture. Without it a window
 * with the light theme was dark for a moment, because the page gets the settings only after that.
 */
export function windowLook(): { backgroundColor: string; additionalArguments: string[] } {
  let theme = 'dark'
  let accent = ''
  try {
    const settings = loadSettings()
    theme = settings.theme || 'dark'
    accent = settings.accentColor || ''
  } catch { /* the window itself says that the settings cannot be read */ }
  const light = theme === 'light' || (theme === 'system' && !nativeTheme.shouldUseDarkColors)
  return { backgroundColor: light ? BACKGROUND.light : BACKGROUND.dark, additionalArguments: [`--whisperio-look=${theme},${accent}`] }
}
