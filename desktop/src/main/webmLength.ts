/**
 * How long a WebM recording is. The recorder writes it as a stream, so the file has no field with its length, and the bytes
 * say nothing: the rate depends on the microphone and on what is recorded. But every block of sound has its time.
 */

const INSIDE = new Set([0x18538067, 0x1549a966, 0x1f43b675, 0xa0]) // Segment, Info, Cluster, BlockGroup: look into them
const TIMECODE_SCALE = 0x2ad7b1
const CLUSTER_TIME = 0xe7
const SIMPLE_BLOCK = 0xa3
const BLOCK = 0xa1

/** In seconds, or null when this is not a WebM file with sound. A file that was cut off counts up to there. */
export function webmSeconds(file: Uint8Array): number | null {
  if (file.length < 4 || file[0] !== 0x1a || file[1] !== 0x45 || file[2] !== 0xdf || file[3] !== 0xa3) return null
  let at = 0
  /** A number that says itself how many bytes it has. Null: all ones, which means "until the end", or nothing there. */
  const readNumber = (keepMark: boolean): number | null => {
    const first = file[at]
    const length = first ? Math.clz32(first) - 23 : 9
    if (length > 8 || at + length > file.length) { at = file.length; return null }
    let value = keepMark ? first : first & (0xff >> length)
    let allOnes = (first & (0xff >> length)) === 0xff >> length
    for (let i = 1; i < length; i++) {
      value = value * 256 + file[at + i]
      allOnes &&= file[at + i] === 0xff
    }
    at += length
    return allOnes && !keepMark ? null : value
  }
  const unsigned = (from: number, size: number): number => {
    let value = 0
    for (let i = from; i < Math.min(from + size, file.length); i++) value = value * 256 + file[i]
    return value
  }

  let scale = 1_000_000 // nanoseconds
  let clusterTime = 0
  let first: number | null = null
  let last = 0
  let blockLength = 0
  while (at < file.length) {
    const id = readNumber(true)
    const size = readNumber(false)
    if (id === null) break
    if (INSIDE.has(id)) continue
    if (size === null) break // only the ones above may be open
    if (id === TIMECODE_SCALE) scale = unsigned(at, size) || scale
    else if (id === CLUSTER_TIME) clusterTime = unsigned(at, size)
    else if ((id === SIMPLE_BLOCK || id === BLOCK) && at + 4 <= file.length) {
      const head = Math.clz32(file[at]) - 23 // the number of the track
      const relative = ((file[at + head] << 8 | file[at + head + 1]) << 16) >> 16
      const time = clusterTime + relative
      if (first === null) first = time
      else if (time > last) blockLength = time - last
      last = Math.max(last, time)
    }
    at += size
  }
  // The last block lasts as long as the one before it.
  return first === null ? null : ((last - first + blockLength) * scale) / 1e9
}
