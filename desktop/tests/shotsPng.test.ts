import { describe, it, expect } from 'vitest'
import { deflateSync } from 'zlib'
import { isBlankPng } from '../e2e-shots/png'

/** A PNG as a browser writes it: 8 bit RGBA. `filter` is the PNG row filter to use. */
function png(width: number, rows: number[][], filter = 0): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(rows.length, 4)
  header[8] = 8
  header[9] = 6
  const raw = rows.flatMap((row, y) => [filter, ...row.map((v, i) => (filter === 1 ? v - (row[i - 4] ?? 0) : filter === 2 ? v - (rows[y - 1]?.[i] ?? 0) : v) & 255)])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))])
}
const row = (...pixels: number[][]): number[] => pixels.flat()
const GREY = [40, 40, 40, 255]

describe('isBlankPng', () => {
  it.each([0, 1, 2])('one colour everywhere is blank (row filter %i)', (f) => expect(isBlankPng(png(3, [row(GREY, GREY, GREY), row(GREY, GREY, GREY)], f))).toBe(true))
  it.each([0, 1, 2])('one different pixel is not (row filter %i)', (f) => expect(isBlankPng(png(3, [row(GREY, GREY, GREY), row(GREY, [41, 40, 40, 255], GREY)], f))).toBe(false))
  it('nothing but transparency is blank', () => expect(isBlankPng(png(2, [row([0, 0, 0, 0], [0, 0, 0, 0])]))).toBe(true))
})
