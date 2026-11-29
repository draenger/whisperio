/** Human name of the microphone a recording is actually using. */

interface DeviceLike {
  deviceId: string
  groupId: string
  kind: string
  label: string
}

/** Drops Chromium's "Default - " alias prefix and the USB vendor:product suffix. */
export function cleanMicLabel(label: string): string {
  return label
    .replace(/^(default|communications|domyślny|domyślne|komunikacja)\s*[-–]\s*/i, '')
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '')
    .trim()
}

/**
 * Name for the live track. When the stream was opened on the "default" /
 * "communications" alias, the label of the physical device behind it (same
 * groupId) is preferred. Returns '' when the browser exposes no name.
 */
export function resolveMicLabel(
  track: { label: string; getSettings?: () => { deviceId?: string; groupId?: string } },
  devices: DeviceLike[] = []
): string {
  const { deviceId, groupId } = track.getSettings?.() ?? {}
  if ((deviceId === 'default' || deviceId === 'communications') && groupId) {
    const real = devices.find(
      (d) =>
        d.kind === 'audioinput' &&
        d.groupId === groupId &&
        d.deviceId !== 'default' &&
        d.deviceId !== 'communications' &&
        d.label
    )
    if (real) return cleanMicLabel(real.label)
  }
  return cleanMicLabel(track.label ?? '')
}
