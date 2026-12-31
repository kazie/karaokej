import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Database } from '../../server/db/database'
import { PlayCounts } from '../../server/plays'
import { MAX_ROOMS, RoomRegistry } from '../../server/rooms'
import { RoomStore } from '../../server/roomStore'
import { SongRepository } from '../../server/songs'
import { MAIN_ROOM, parseRoomCode, type RoomCode } from '../../src/shared/rooms'
import { initialScan } from '../../src/shared/session'
import { DEFAULT_SETTINGS } from '../../src/shared/settings'
import { dbWithSongs, joinRoom, storedPlays } from './helpers'

const START = Temporal.Instant.fromEpochMilliseconds(0)
const hoursLater = (hours: number) => START.add({ hours })

let db: Database
let now: Temporal.Instant

/** A registry over the same database: calling it again is a server restart. */
const startServer = (plays?: PlayCounts) =>
  new RoomRegistry({ songs: new SongRepository(db), store: new RoomStore(db), now: () => now, plays })

beforeEach(() => {
  now = START
  db = dbWithSongs()
})

describe('RoomRegistry', () => {
  it('keeps queues, settings and screens of different rooms apart', () => {
    const registry = startServer()
    const a = joinRoom(registry, registry.create()!)
    const b = joinRoom(registry, registry.create()!)
    const main = joinRoom(registry, MAIN_ROOM)
    a.send({ type: 'hello', role: 'screen' })
    a.send({ type: 'enqueue', songId: 's1' })
    a.send({ type: 'updateSettings', settings: { autoSkipInterludes: true } })
    expect(a.state()).toMatchObject({ screens: 1, current: { song: { title: 'One' } } })
    for (const other of [b, main]) {
      expect(other.state()).toMatchObject({ screens: 0, current: null, settings: DEFAULT_SETTINGS })
    }
  })

  it('has no connection to offer for an unknown room', () => {
    expect(startServer().join(parseRoomCode('ABCDEFGH')!, () => {})).toBeNull()
  })

  it('continues every room after a restart, mid-song', () => {
    const before = startServer()
    const room = before.create()!
    const screen = joinRoom(before, room)
    screen.send({ type: 'hello', role: 'screen' })
    screen.send({ type: 'enqueue', songId: 's1', singer: 'Kim' })
    screen.send({ type: 'enqueue', songId: 's2' })
    screen.send({ type: 'updateSettings', settings: { leadInMs: 8000 } })
    screen.send({ type: 'loaded', itemId: screen.state().current!.id, durationMs: 60_000 })
    screen.send({ type: 'seekBy', deltaMs: 1000 })
    const saved = screen.state()

    const after = joinRoom(startServer(), room)
    // Everything but who is connected; the request number too, or the screen would ignore new requests.
    expect(after.state()).toEqual({ ...saved, screens: 0 })
    expect(after.state()).toMatchObject({ status: 'playing', request: { seq: 1 } })
  })

  it('finishes a break that ran out while the server was down', async () => {
    const before = startServer()
    const room = before.create()!
    const screen = joinRoom(before, room)
    screen.send({ type: 'hello', role: 'screen' })
    screen.send({ type: 'updateSettings', settings: { breakMs: 120_000 } })
    for (const songId of ['s1', 's2']) screen.send({ type: 'enqueue', songId })
    screen.send({ type: 'ended', itemId: screen.state().current!.id })
    expect(screen.state()).toMatchObject({ status: 'break', breakEndsAt: 120_000 })

    now = hoursLater(1)
    const after = joinRoom(startServer(), room)
    await vi.waitFor(() =>
      expect(after.state()).toMatchObject({ status: 'loading', current: { song: { title: 'Two' } } }),
    )
  })

  it('removes rooms unused for 12 hours, but never the main room or one in use', () => {
    const registry = startServer()
    const [left, used] = [registry.create()!, registry.create()!]
    const visitor = joinRoom(registry, left)
    joinRoom(registry, used)
    now = hoursLater(10)
    visitor.leave()
    now = hoursLater(21)
    registry.removeIdle()
    expect(registry.join(left, () => {})).not.toBeNull()

    const again = startServer()
    joinRoom(again, used)
    now = hoursLater(50)
    again.removeIdle()
    expect(again.join(left, () => {})).toBeNull()
    expect(again.join(used, () => {})).not.toBeNull()
    expect(again.join(MAIN_ROOM, () => {})).not.toBeNull()
    expect(startServer().join(left, () => {})).toBeNull()
  })

  it('counts the 12 hours from when a room was last in use, even if the server stopped or crashed', () => {
    const before = startServer()
    const [stopped, crashed] = [before.create()!, before.create()!]
    const guest = joinRoom(before, stopped)
    joinRoom(before, crashed)
    now = hoursLater(13)
    before.removeIdle() // the hourly cleanup
    guest.leave()
    joinRoom(before, stopped)
    now = hoursLater(14)
    before.touchConnected() // the server stops

    now = hoursLater(24)
    const after = startServer()
    after.removeIdle()
    for (const room of [stopped, crashed]) expect(after.has(room)).toBe(true)
    now = hoursLater(26)
    after.removeIdle()
    for (const room of [stopped, crashed]) expect(after.has(room)).toBe(false)
  })

  it('tells new rooms about the library too', () => {
    const registry = startServer()
    registry.setScan({ ...initialScan, songCount: 7 })
    expect(joinRoom(registry, registry.create()!).state().scan.songCount).toBe(7)
  })

  it('makes space at the limit by dropping empty rooms, never ones in use', () => {
    const registry = startServer()
    const busy = registry.create()!
    joinRoom(registry, busy).send({ type: 'enqueue', songId: 's1' })
    now = hoursLater(1)
    const unused = registry.create()!
    now = hoursLater(2)
    const others = Array.from({ length: MAX_ROOMS - 3 }, () => registry.create()!)
    expect(registry.create()).not.toBeNull()
    expect(registry.has(unused)).toBe(false)
    for (const room of [MAIN_ROOM, busy, ...others]) expect(registry.has(room)).toBe(true)
  })

  it('creates no more rooms when all are in use', () => {
    const registry = startServer()
    for (let i = 1; i < MAX_ROOMS; i++) joinRoom(registry, registry.create()!)
    expect(registry.create()).toBeNull()
  })

  it('plays on when rooms cannot be saved', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const registry = startServer()
      const screen = joinRoom(registry, registry.create()!)
      db.exec('DROP TABLE rooms') // from here on, every write fails
      screen.send({ type: 'hello', role: 'screen' })
      for (const songId of ['s1', 's2']) screen.send({ type: 'enqueue', songId })
      screen.send({ type: 'ended', itemId: screen.state().current!.id })
      expect(screen.state()).toMatchObject({ status: 'loading', current: { song: { title: 'Two' } } })
      screen.leave()
      now = hoursLater(13)
      registry.removeIdle()
      expect(log).toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})

describe('RoomRegistry, counting plays', () => {
  const startCounting = () => startServer(new PlayCounts(db))

  /** A new room with a screen that is playing s1, 60 s long; s2 waits. */
  function startSong(registry: RoomRegistry) {
    const room = registry.create()!
    const screen = joinRoom(registry, room)
    screen.send({ type: 'hello', role: 'screen' })
    for (const songId of ['s1', 's2']) screen.send({ type: 'enqueue', songId })
    const itemId = screen.state().current!.id
    screen.send({ type: 'loaded', itemId, durationMs: 60_000 })
    return { room, screen, itemId }
  }

  /** The same room after a restart, with its screen back. */
  function restart(room: RoomCode) {
    const screen = joinRoom(startCounting(), room)
    screen.send({ type: 'hello', role: 'screen' })
    return screen
  }

  it('counts a played song in the current month', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 15) })
    try {
      const { screen, itemId } = startSong(startCounting())
      screen.send({ type: 'progress', itemId, positionMs: 40_000 })
      expect(storedPlays(db)).toEqual([{ song_id: 's1', month: '2026-12', plays: 1 }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes nothing with counting off, and leaves earlier counts', () => {
    db.exec("INSERT INTO song_plays VALUES ('s1', '2026-01', 3)")
    const { screen, itemId } = startSong(startServer())
    screen.send({ type: 'progress', itemId, positionMs: 40_000 })
    screen.send({ type: 'ended', itemId })
    expect(screen.state().current?.song.title).toBe('Two')
    expect(storedPlays(db)).toEqual([{ song_id: 's1', month: '2026-01', plays: 3 }])
  })

  it('plays on when a play cannot be written', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { screen, itemId } = startSong(startCounting())
      db.exec('DROP TABLE song_plays') // from here on, counting fails
      screen.send({ type: 'progress', itemId, positionMs: 40_000 })
      expect(screen.state()).toMatchObject({ status: 'playing', positionMs: 40_000 })
      screen.send({ type: 'ended', itemId })
      expect(screen.state().current?.song.title).toBe('Two')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })

  it('counts a song once when the server restarts while it plays on', () => {
    const { room, screen, itemId } = startSong(startCounting())
    // The only report past the middle before the restart.
    screen.send({ type: 'progress', itemId, positionMs: 30_000 })

    const after = restart(room)
    after.send({ type: 'progress', itemId, positionMs: 45_000 })
    after.send({ type: 'ended', itemId })
    expect(storedPlays(db)).toMatchObject([{ song_id: 's1', plays: 1 }])
  })

  it('counts a song once when it is restarted, the room is saved, and the server restarts', () => {
    const { room, screen, itemId } = startSong(startCounting())
    screen.send({ type: 'progress', itemId, positionMs: 40_000 })
    screen.send({ type: 'restart' })
    screen.send({ type: 'progress', itemId, positionMs: 1_000 })
    // Saves the room, with the song near its start.
    screen.send({ type: 'enqueue', songId: 's1' })

    const after = restart(room)
    after.send({ type: 'progress', itemId, positionMs: 45_000 })
    expect(storedPlays(db)).toMatchObject([{ song_id: 's1', plays: 1 }])
  })

  it('counts a song that reaches the middle after a restart', () => {
    const { room, screen, itemId } = startSong(startCounting())
    screen.send({ type: 'progress', itemId, positionMs: 10_000 })

    const after = restart(room)
    expect(storedPlays(db)).toEqual([])
    after.send({ type: 'progress', itemId, positionMs: 45_000 })
    expect(storedPlays(db)).toMatchObject([{ song_id: 's1', plays: 1 }])
  })
})

describe('RoomRegistry, songs whose files have moved', () => {
  /** What the indexer says when the file of s1 has moved. */
  const moveOne = (registry: RoomRegistry) => {
    const row = { ...new SongRepository(db).byId('s1')!, id: 'n1', path: 'B/one.kfn', category: 'B' }
    registry.followMoves(new Map([['s1', row]]))
  }

  it('does not count that as use of a room nobody is in', () => {
    const registry = startServer()
    const code = registry.create()!
    const room = joinRoom(registry, code)
    room.send({ type: 'enqueue', songId: 's1' })
    room.leave()

    now = hoursLater(11)
    moveOne(registry)
    now = hoursLater(12)
    const restarted = startServer()
    restarted.removeIdle()
    expect(restarted.has(code)).toBe(false)
  })

  it('follows them in every room, saves that, and counts plays for the new place', () => {
    const plays = new PlayCounts(db)
    const registry = startServer(plays)
    const codes = [MAIN_ROOM, registry.create()!]
    const [a, b] = codes.map((code) => joinRoom(registry, code))
    for (const room of [a!, b!]) {
      room.send({ type: 'hello', role: 'screen' })
      room.send({ type: 'enqueue', songId: 's2' })
      room.send({ type: 'enqueue', songId: 's1', singer: 'Kim' })
    }

    moveOne(registry)

    const queued = { singer: 'Kim', song: { id: 'n1', path: 'B/one.kfn', category: 'B' } }
    expect([a!.state().queue, b!.state().queue]).toMatchObject([[queued], [queued]])
    const restarted = startServer(plays)
    expect(codes.map((code) => joinRoom(restarted, code).state().queue)).toMatchObject([[queued], [queued]])

    a!.send({ type: 'skip' })
    const itemId = a!.state().current!.id
    a!.send({ type: 'loaded', itemId, durationMs: 1000 })
    a!.send({ type: 'progress', itemId, positionMs: 600 })
    expect(storedPlays(db)).toMatchObject([{ song_id: 'n1', plays: 1 }])
  })
})
