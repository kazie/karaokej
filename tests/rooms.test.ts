import { describe, expect, it } from 'vitest'
import { formatRoomCode, parseRoomCode, roomPath } from '../src/shared/rooms'

describe('room codes', () => {
  it('reads a code however it was typed', () => {
    for (const typed of ['ABCDEFGH', 'abcd-efgh', ' abcd efgh '])
      expect(parseRoomCode(typed)).toBe('ABCDEFGH')
  })

  it('rejects anything that cannot be a room', () => {
    for (const typed of ['', 'ABCDEFG', 'ABCDEFGHJ', 'ABCDEFG0', '../../etc'])
      expect(parseRoomCode(typed)).toBeNull()
  })

  it('shows codes in two groups, and puts them whole in addresses', () => {
    const room = parseRoomCode('ABCDEFGH')!
    expect(formatRoomCode(room)).toBe('ABCD-EFGH')
    expect(roomPath(room, 'screen')).toBe('/r/ABCDEFGH/screen')
    expect(roomPath(room)).toBe('/r/ABCDEFGH')
  })
})
