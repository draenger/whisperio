import { describe, expect, it } from 'vitest'
import { serverOrigin } from '../src/shared/serverOrigin'

describe('the server of an address', () => {
  it('is the same whatever the path, and another one for anything else', () => {
    const saved = serverOrigin('http://nas.local:9000/v1')
    for (const same of ['http://nas.local:9000', ' HTTP://NAS.LOCAL:9000/other ']) expect(serverOrigin(same)).toBe(saved)
    for (const other of ['http://nas.locl:9000/v1', 'http://nas.local/v1', 'http://nas.local:9001/v1', 'https://nas.local:9000/v1', 'http://nas.local:9000@evil.local/v1', 'http://nas.local.example.com:9000']) {
      expect(serverOrigin(other)).not.toBe(saved)
    }
    expect(serverOrigin('https://nas.example.com:443/v1')).toBe(serverOrigin('https://nas.example.com'))
  })

  it.each(['', '   ', undefined, null, 'nas', 'file:///etc', 'javascript:1'])('is empty for %s', (address) => {
    expect(serverOrigin(address)).toBe('')
  })
})
