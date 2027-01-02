import { afterEach, expect, it, vi } from 'vitest'
import { webmToWav } from '../src/renderer/audio/webmToWav'

afterEach(() => { vi.unstubAllGlobals() })
const samplesOf = async (...channels: number[][]): Promise<number[]> => {
  vi.stubGlobal('AudioContext', class {
    decodeAudioData = async (): Promise<object> => ({ numberOfChannels: channels.length, getChannelData: (i: number) => Float32Array.from(channels[i]) })
    close = async (): Promise<void> => {}
  })
  return [...new Int16Array((await webmToWav(new ArrayBuffer(4))).slice(44))]
}

it('one channel stays as it is', async () => {
  expect(await samplesOf([0, 0.5, -0.5])).toEqual([0, 16383, -16384])
})

it('who is only on the right side of a stereo file is heard too', async () => {
  expect(await samplesOf([0, 0, 1], [0, 1, 1])).toEqual([0, 16383, 32767])
})
