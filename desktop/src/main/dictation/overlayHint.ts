/** Pure helpers for the hold-to-talk overlay hint (no electron imports). */

export type HotkeyMode = 'toggle' | 'hold'

/** Electron accelerator for the media Play/Pause key (e.g. a Bluetooth headset button). */
export const MEDIA_PLAY_PAUSE = 'MediaPlayPause'

/** Media keys have no key-up we can watch, so they only ever work as a toggle. */
export function isMediaKeyAccelerator(accel: string | null | undefined): boolean {
  return !!accel && /^Media(PlayPause|NextTrack|PreviousTrack|Stop)$/.test(accel.trim())
}

/** Mode actually used for a given hotkey: a media key forces toggle. */
export function effectiveHotkeyMode(mode: HotkeyMode, accel: string | null | undefined): HotkeyMode {
  return isMediaKeyAccelerator(accel) ? 'toggle' : mode
}

/** Hold-to-talk needs a native key-state backend: Windows and macOS only. */
export function isHoldSupported(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin'
}

/** True when the dictate hotkeys actually run in hold mode on this platform
 * (Linux silently falls back to toggle). */
export function isHoldEffective(mode: HotkeyMode, platform: NodeJS.Platform): boolean {
  return mode === 'hold' && isHoldSupported(platform)
}

/** Hint shown in the recording overlay. Mirrors DictationOverlay.tsx. */
export function stopHint(mode: HotkeyMode, hotkey: string, platform: NodeJS.Platform): string {
  return isHoldEffective(mode, platform)
    ? `Release ${hotkey} to transcribe · Escape to cancel`
    : `Press ${hotkey} to stop · Escape to cancel`
}
