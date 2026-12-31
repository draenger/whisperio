import { inflateSync } from 'zlib'

/** True when every pixel is the same: a picture of a window that had nothing to show. 8 bit RGB(A) only. */
export function isBlankPng(png: Buffer): boolean {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const size = png[25] === 6 ? 4 : 3 // colour type: RGBA or RGB
  const data: Buffer[] = []
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * size
  let above = Buffer.alloc(stride)
  let first: Buffer | null = null
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1)
    const filter = raw[start]
    const row = Buffer.from(raw.subarray(start + 1, start + 1 + stride))
    for (let i = 0; i < stride; i++) {
      const left = i < size ? 0 : row[i - size]
      const up = above[i]
      const corner = i < size ? 0 : above[i - size]
      row[i] += filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0
    }
    first ??= Buffer.from(row.subarray(0, size))
    for (let i = 0; i < stride; i++) if (row[i] !== first[i % size]) return false
    above = row
  }
  return true
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}
