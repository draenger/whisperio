import { runsOnDevice } from './onDevice'

/**
 * Where the audio of a recording went: every place it was given to, in order, and also when that failed.
 * Undefined = nobody wrote it down (older recordings). Then nothing may claim that the audio stayed here.
 */
export type AudioTrail = string[]

/** The audio did not leave this computer. Every other place is the id of a provider. */
export const THIS_COMPUTER = 'device'

export const placeOf = (provider: string, settings: { openaiBaseUrl?: string }): string =>
  runsOnDevice(provider, settings) ? THIS_COMPUTER : provider

/** The same object when there is nothing to add. */
export function addPlace(trail: AudioTrail | undefined, place: string): AudioTrail | undefined {
  // "This computer" after an unknown past would read as "never left".
  if (!trail) return place === THIS_COMPUTER ? undefined : [place]
  return trail.includes(place) ? trail : [...trail, place]
}

export function audioTrailText(trail: AudioTrail | undefined, nameOf: (provider: string) => string): string {
  if (!trail) return 'Not known'
  const away = trail.filter((p) => p !== THIS_COMPUTER).map((p) => (p === 'selfhosted' ? 'your own server' : nameOf(p)))
  if (away.length > 0) return `Sent to ${away.join(', ')}`
  return trail.length > 0 ? 'Stayed on this computer' : 'Not sent anywhere yet'
}
