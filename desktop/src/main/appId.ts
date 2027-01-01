import { existsSync, unlinkSync } from 'fs'
import { join, normalize } from 'path'

/**
 * Who this is for Windows: the name on notifications, the group on the taskbar. The installed program has the id of the
 * installer. A run from the repository has its own one: Electron makes a shortcut "Electron" in the Start menu for its
 * notifications, and with the same id Windows then called the installed Whisperio "Electron" too.
 */
export const appId = (isPackaged: boolean): string => (isPackaged ? 'com.whisperio.app' : 'com.whisperio.app.dev')

/** Takes that shortcut away again, and only when it leads to this very Electron. */
export function removeOwnShortcut(appData: string, execPath: string, platform: string, targetOf: (file: string) => string): boolean {
  if (platform !== 'win32') return false
  const file = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk')
  try {
    if (!existsSync(file) || normalize(targetOf(file)).toLowerCase() !== normalize(execPath).toLowerCase()) return false
    unlinkSync(file)
    return true
  } catch {
    return false
  }
}
