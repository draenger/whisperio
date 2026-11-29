import { describe, it, expect } from 'vitest'
import { createSegmenter, levelDbfs, LIVE_MAX_CHUNK_MS, type Cut } from '../src/renderer/audio/liveSegmenter'

const SPEECH = -20
const QUIET = -70

function feed(s: ReturnType<typeof createSegmenter>, level: number, ms: number): Cut[] {
  const cuts: Cut[] = []
  for (let t = 0; t < ms; t += 100) {
    const cut = s.push(level, 100)
    if (cut) cuts.push(cut)
  }
  return cuts
}

describe('live segmenter', () => {
  it('cuts at a pause after speech', () => {
    const s = createSegmenter()
    expect(feed(s, SPEECH, 3000)).toEqual([])
    expect(feed(s, QUIET, 600)).toEqual([])
    expect(feed(s, QUIET, 200)).toEqual([{ speech: true }])
  })
  it('does not cut a very short utterance until the chunk is long enough', () => {
    const s = createSegmenter()
    feed(s, SPEECH, 500)
    expect(feed(s, QUIET, 1900)).toEqual([])
    expect(feed(s, QUIET, 200)).toEqual([{ speech: true }])
  })
  it('never reports speech for a long think in silence', () => {
    const cuts = feed(createSegmenter(), QUIET, LIVE_MAX_CHUNK_MS * 2)
    expect(cuts).toEqual([{ speech: false }, { speech: false }])
  })
  it('forces a cut in non-stop speech', () => {
    expect(feed(createSegmenter(), SPEECH, LIVE_MAX_CHUNK_MS)).toEqual([{ speech: true }])
  })
  it('adapts to a noisy room', () => {
    const s = createSegmenter()
    feed(s, -45, 30000)
    feed(s, SPEECH, 3000)
    expect(feed(s, -45, 800)).toEqual([{ speech: true }])
  })
  it('counts quiet speech from the very first words', () => {
    const s = createSegmenter()
    feed(s, -46, 1000)
    expect(s.hasSpeech()).toBe(true)
  })
  it('measures levels', () => {
    expect(levelDbfs(new Float32Array(16))).toBe(-100)
    expect(levelDbfs(new Float32Array(16).fill(1))).toBeCloseTo(0)
  })
})
