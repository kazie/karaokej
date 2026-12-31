import { beforeEach, describe, expect, it } from 'vitest'
import { openDb, type Database } from '../../server/db/database'
import { PlayCounts } from '../../server/plays'
import { storedPlays } from './helpers'

let db: Database
let plays: PlayCounts

beforeEach(() => {
  db = openDb(':memory:')
  plays = new PlayCounts(db)
})

const stored = () => storedPlays(db)

describe('PlayCounts', () => {
  it('counts each play of a song, a month at a time', () => {
    plays.add('a', '2026-12')
    plays.add('a', '2026-12')
    plays.add('b', '2026-12')
    plays.add('a', '2027-01')
    expect(stored()).toEqual([
      { song_id: 'a', month: '2026-12', plays: 2 },
      { song_id: 'a', month: '2027-01', plays: 1 },
      { song_id: 'b', month: '2026-12', plays: 1 },
    ])
  })

  it('gives a moved song its plays', () => {
    plays.add('old', '2026-11')
    plays.add('old', '2026-12')
    plays.add('other', '2026-12')
    plays.move('old', 'new')
    expect(stored()).toEqual([
      { song_id: 'new', month: '2026-11', plays: 1 },
      { song_id: 'new', month: '2026-12', plays: 1 },
      { song_id: 'other', month: '2026-12', plays: 1 },
    ])
  })

  it('adds them to the plays that the new place already has, month by month', () => {
    plays.add('old', '2026-11')
    plays.add('old', '2026-12')
    plays.add('new', '2026-12')
    plays.add('new', '2026-12')
    plays.add('new', '2027-01')
    plays.move('old', 'new')
    expect(stored()).toEqual([
      { song_id: 'new', month: '2026-11', plays: 1 },
      { song_id: 'new', month: '2026-12', plays: 3 },
      { song_id: 'new', month: '2027-01', plays: 1 },
    ])
  })

  it('leaves the plays of the new place alone when the moved song has none', () => {
    plays.add('new', '2026-12')
    plays.move('old', 'new')
    expect(stored()).toEqual([{ song_id: 'new', month: '2026-12', plays: 1 }])
  })

  // A new column could hold who sang, or when: that must not happen without anyone noticing.
  it('stores the song, the month and a number, and nothing else', () => {
    const columns = db.prepare("SELECT name FROM pragma_table_info('song_plays')").all()
    expect(columns.map((c) => c.name)).toEqual(['song_id', 'month', 'plays'])
  })
})
