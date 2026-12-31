const TONES = { start: [660, 880], end: [880, 660] } as const
/** Quiet on purpose: a sign, not an alarm. */
const VOLUME = 0.05
const NOTE_S = 0.07

/** Two short notes, up for the start of a recording and down for its end. Made here, so there is no sound file. */
export function playCue(kind: keyof typeof TONES): void {
  try {
    const ctx = new AudioContext()
    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    const from = ctx.currentTime + 0.01
    gain.gain.setValueAtTime(0, from)
    gain.gain.linearRampToValueAtTime(VOLUME, from + 0.01)
    gain.gain.setValueAtTime(VOLUME, from + 2 * NOTE_S - 0.03)
    gain.gain.linearRampToValueAtTime(0, from + 2 * NOTE_S)
    const tone = ctx.createOscillator()
    TONES[kind].forEach((hz, i) => tone.frequency.setValueAtTime(hz, from + i * NOTE_S))
    tone.connect(gain)
    tone.onended = () => { void ctx.close() }
    tone.start(from)
    tone.stop(from + 2 * NOTE_S)
  } catch (err) {
    console.error('[Whisperio] The recording sound could not be played:', (err as Error)?.name)
  }
}
