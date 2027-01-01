/** Each loudness given to the watcher covers this much sound. */
export const FRAME_MS = 50
/** Smoothed over this many frames, so that the gaps inside a word do not count as silence. */
const SMOOTH_FRAMES = 5
/** The noise of the room is taken from the last half minute. */
const ROOM_FRAMES = 30_000 / FRAME_MS
/** Switching the microphone on can make a click. */
const FIRST_FRAMES = 6
/** With less between the room and the voice nobody can tell them apart, and then nothing is stopped. */
const MIN_DISTANCE_DB = 12
/** From the room up to the voice: below this share it is silence. */
const SILENCE_SHARE = 0.3
/** But never more than this above the room: after one loud word a quiet one still counts. */
const MOST_ABOVE_ROOM_DB = 10
/** Somebody speaks when the sound goes on for this long. A door, a cough or a key is shorter, and so is a single "yes". */
const VOICE_FRAMES = 700 / FRAME_MS
/** The bar tells so many seconds before the end that it is coming. */
const TELL_S = 2
const DEEPEST_DB = -75

/**
 * Calls `onSilence` once, when somebody has spoken and then been silent for `seconds`. What silence is depends on the noise
 * of the room and on the voice, not on a fixed level. In doubt it does nothing: a recording that is too long loses no words.
 * It counts sound that was heard, not time that went by, so a page that the system slows down never stops too early.
 * `onLeft` hears the seconds that are left shortly before the end, and null when somebody speaks again.
 */
export function watchForSilence(seconds: number, onSilence: () => void, onLeft?: (seconds: number | null) => void): (framesDb: readonly number[]) => void {
  const room: number[] = []
  const lately: number[] = []
  let seen = 0
  let voice = -Infinity
  let quiet = -Infinity
  /** Frames of sound in a row, until it is clear that somebody speaks. */
  let run = 0
  let silentMs = 0
  let done = false
  let told: number | null = null
  const tell = (left: number | null): void => {
    if (left === told) return
    told = left
    onLeft?.(left)
  }
  return (framesDb) => {
    for (const frame of framesDb) {
      if (done) return
      if (++seen <= FIRST_FRAMES) continue
      const db = Math.max(DEEPEST_DB, frame)
      room.push(db)
      if (room.length > ROOM_FRAMES) room.shift()
      lately.push(10 ** (db / 10))
      if (lately.length > SMOOTH_FRAMES) lately.shift()
      const now = 10 * Math.log10(lately.reduce((sum, p) => sum + p, 0) / lately.length)
      // The quietest tenth: also in a long sentence there are gaps between the words.
      if (seen % 10 === 0 || quiet === -Infinity) quiet = [...room].sort((a, b) => a - b)[Math.floor(room.length / 10)]
      voice = Math.max(voice, now)
      const distance = voice - quiet
      if (distance < MIN_DISTANCE_DB || now >= quiet + Math.min(MOST_ABOVE_ROOM_DB, SILENCE_SHARE * distance)) {
        silentMs = 0
        tell(null)
        if (distance >= MIN_DISTANCE_DB && run < VOICE_FRAMES) run++
        continue
      }
      if (run < VOICE_FRAMES) {
        run = 0
        continue
      }
      silentMs += FRAME_MS
      if (silentMs >= seconds * 1000) {
        done = true
        onSilence()
      } else if (silentMs >= (seconds - TELL_S) * 1000) tell(Math.ceil(seconds - silentMs / 1000))
    }
  }
}
