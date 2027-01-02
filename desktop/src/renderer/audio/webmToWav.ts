const HEADER = 44

/** Recordings that follow each other, as one. A WebM file cannot be put behind another one, sound can. */
export async function joinToWav(recordings: ArrayBuffer[]): Promise<ArrayBuffer> {
  const wavs: ArrayBuffer[] = []
  for (const recording of recordings) wavs.push(await webmToWav(recording))
  const size = wavs.reduce((sum, wav) => sum + wav.byteLength - HEADER, 0)
  const joined = new Uint8Array(HEADER + size)
  joined.set(new Uint8Array(wavs[0], 0, HEADER))
  let at = HEADER
  for (const wav of wavs) {
    joined.set(new Uint8Array(wav, HEADER), at)
    at += wav.byteLength - HEADER
  }
  const view = new DataView(joined.buffer)
  view.setUint32(4, 36 + size, true)
  view.setUint32(40, size, true)
  return joined.buffer
}

/** All channels as one. In an interview each person can have a side of their own. */
function mixed(sound: AudioBuffer): Float32Array {
  const pcm = sound.getChannelData(0)
  for (let channel = 1; channel < sound.numberOfChannels; channel++) {
    const other = sound.getChannelData(channel)
    for (let i = 0; i < pcm.length; i++) pcm[i] += other[i]
  }
  if (sound.numberOfChannels > 1) for (let i = 0; i < pcm.length; i++) pcm[i] /= sound.numberOfChannels
  return pcm
}

/** 16 kHz mono WAV, the only format local speech models read. */
export async function webmToWav(webmBuffer: ArrayBuffer): Promise<ArrayBuffer> {
  const audioCtx = new AudioContext({ sampleRate: 16000 })
  try {
    const decoded = await audioCtx.decodeAudioData(webmBuffer.slice(0))
    const pcm = mixed(decoded)
    const wavBuffer = new ArrayBuffer(44 + pcm.length * 2)
    const view = new DataView(wavBuffer)
    const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)) }
    writeStr(0, 'RIFF')
    view.setUint32(4, 36 + pcm.length * 2, true)
    writeStr(8, 'WAVE')
    writeStr(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, 16000, true)
    view.setUint32(28, 32000, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    writeStr(36, 'data')
    view.setUint32(40, pcm.length * 2, true)
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]))
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
    }
    return wavBuffer
  } finally {
    await audioCtx.close()
  }
}
