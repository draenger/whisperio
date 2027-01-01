/** The sizes of everything in the windows, in percent. */
export const TEXT_SIZES: readonly number[] = [100, 110, 125, 140]

/** The next bigger (1) or smaller (-1) one; the last one stays. 0 = the usual size. */
export function stepTextSize(now: number, step: 1 | -1 | 0): number {
  if (step === 0) return 100
  const at = TEXT_SIZES.indexOf(now)
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, (at < 0 ? 0 : at) + step))]
}
