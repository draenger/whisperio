import { describe, it, expect } from 'vitest'
import { barHint } from '../src/shared/barHint'

describe('the keys named on the recording bar', () => {
  it.each([
    [{ stopHotkey: 'F9', canCancel: true }, 'F9 to finish', 'Esc to cancel'],
    [{ stopHotkey: 'F9', hold: true, canCancel: true }, 'Release F9 to finish', 'Esc to cancel'],
    [{ stopHotkey: 'F9', sends: true, canCancel: true }, 'F9 to finish, then Enter', 'Esc to cancel'],
    [{ stopHotkey: 'F9', command: true, canCancel: true }, 'F9 to rewrite the clipboard', 'Esc to cancel'],
    [{ stopHotkey: '', canCancel: true }, 'Stop to finish', 'Esc to cancel'],
    // Another program holds Escape: do not name a key that does nothing.
    [{ stopHotkey: 'F9', canCancel: false }, 'F9 to finish', ''],
    [{ stopHotkey: 'F9', live: true, canCancel: true }, 'F9 to finish, pastes as you speak', 'Esc to stop'],
    [{ stopHotkey: 'F9', canCancel: true, endsIn: 2 }, 'Silence: ends in 2 s', 'speak to go on'],
    [{ stopHotkey: 'F9', conversation: true, canCancel: false }, 'Stop saves it to your recordings', '']
  ])('%j', (info, finish, cancel) => {
    expect(barHint(info)).toEqual({ finish, cancel })
  })
})
