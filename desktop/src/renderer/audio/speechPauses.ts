import { FRAME_MS } from './silenceStop'

/** Shorter pieces give worse text: the model hears too little around each word. */
const SHORTEST_PIECE_MS = 4000
/** A pause between two sentences, not the one before a difficult word. */
const PAUSE_MS = 800
const SPEECH_MS = 200
const SOUND_MS = 100
const FLOOR_DB = -50
const ABOVE_ROOM_DB = 10
/** However loud the room is, this is speech. */
const ALWAYS_SPEECH_DB = -32

/**
 * Finds the pauses in which a dictation can be cut without going through a word. `heard` says true when the piece should
 * end now. In steady noise it finds none, and then nothing is cut: the whole text comes at the end, as without this.
 */
export function findPauses(): { heard: (framesDb: readonly number[]) => boolean; sound: () => boolean } {
  // Starts low, so that a quiet voice counts until the room proves to be louder.
  let room = FLOOR_DB - ABOVE_ROOM_DB
  let length = 0
  let voiced = 0
  let quiet = 0
  return {
    heard(framesDb) {
      for (const frame of framesDb) {
        const db = Number.isFinite(frame) ? Math.max(-100, frame) : -100
        room = db < room ? db : room + Math.min(db - room, FRAME_MS / 1000) // down at once, up by 1 dB a second
        length += FRAME_MS
        if (db >= Math.min(ALWAYS_SPEECH_DB, Math.max(FLOOR_DB, room + ABOVE_ROOM_DB))) {
          voiced += FRAME_MS
          quiet = 0
        } else quiet += FRAME_MS
      }
      if (voiced < SPEECH_MS || length < SHORTEST_PIECE_MS || quiet < PAUSE_MS) return false
      length = voiced = quiet = 0
      return true
    },
    sound: () => voiced >= SOUND_MS
  }
}
