import { randomInt } from 'node:crypto'
import { errorMessage } from '../src/shared/errors'
import type { ScanStatus, SessionSettings, SessionState } from '../src/shared/protocol'
import {
  MAIN_ROOM,
  parseRoomCode,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  type RoomCode,
} from '../src/shared/rooms'
import { initialScan, initialState } from '../src/shared/session'
import { SessionHub, type HubClient } from './hub'
import type { PlayCounts } from './plays'
import type { RoomStore } from './roomStore'
import { toSong, type SongRepository, type SongRow } from './songs'

/** Rooms nobody has been connected to for this long are removed. */
const ROOM_IDLE = Temporal.Duration.from({ hours: 12 })
/** How often to look for abandoned rooms. */
export const ROOM_CLEANUP_INTERVAL = Temporal.Duration.from({ hours: 1 })
/** Strangers may be able to create rooms, so their number is bounded. */
export const MAX_ROOMS = 500

interface Room {
  hub: SessionHub
  lastActiveAt: Temporal.Instant
}

/** One client's connection to one room; it can't reach any other. */
export interface RoomConnection {
  receive: (raw: string) => void
  leave: () => void
}

export interface RoomRegistryOptions {
  songs: SongRepository
  store: RoomStore
  /** Where to count the songs that are played; left out, they aren't counted. */
  plays?: PlayCounts
  now?: () => Temporal.Instant
}

function randomCode(): RoomCode {
  const chars = Array.from(
    { length: ROOM_CODE_LENGTH },
    () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)],
  )
  const code = parseRoomCode(chars.join(''))
  if (!code) throw new Error('Generated an invalid room code')
  return code
}

/** All rooms, each with its own session, restored from the store at startup. */
export class RoomRegistry {
  private readonly rooms = new Map<RoomCode, Room>()
  private readonly songs: SongRepository
  private readonly store: RoomStore
  private readonly plays: PlayCounts | undefined
  private readonly now: () => Temporal.Instant
  private scan: ScanStatus = initialScan

  constructor({ songs, store, plays, now = () => Temporal.Now.instant() }: RoomRegistryOptions) {
    this.songs = songs
    this.store = store
    this.plays = plays
    this.now = now
    for (const { code, session, lastActiveAt } of store.all()) this.open(code, lastActiveAt, session)
    if (!this.rooms.has(MAIN_ROOM)) this.add(MAIN_ROOM)
  }

  /** Create a room, making space by dropping the longest unused empty one; null when all are in use. */
  create(settings?: SessionSettings): RoomCode | null {
    if (this.rooms.size >= MAX_ROOMS && !this.removeOldestEmpty()) return null
    let code = randomCode()
    while (this.rooms.has(code)) code = randomCode()
    this.add(code, settings)
    return code
  }

  has(code: RoomCode): boolean {
    return this.rooms.has(code)
  }

  /** Connect a client to a room; null when there is no such room. */
  join(code: RoomCode, send: HubClient['send']): RoomConnection | null {
    const room = this.rooms.get(code)
    if (!room) return null
    const client = room.hub.connect(send)
    this.touch(code, room)
    return {
      receive: (raw) => room.hub.handle(client, raw),
      leave: () => {
        room.hub.disconnect(client)
        this.touch(code, room)
      },
    }
  }

  setScan(scan: ScanStatus): void {
    this.scan = scan
    for (const { hub } of this.rooms.values()) hub.setScan(scan)
  }

  /** Let the queues follow songs whose files have moved, given by their old id. */
  followMoves(moved: ReadonlyMap<string, SongRow>): void {
    const songs = new Map([...moved].map(([from, row]) => [from, toSong(row)]))
    for (const { hub } of this.rooms.values()) hub.dispatch({ type: 'moved', songs })
  }

  /** Save that rooms with someone connected are in use now; otherwise only joining, leaving and changes are. */
  touchConnected(): void {
    for (const [code, room] of this.rooms) if (room.hub.clientCount) this.touch(code, room)
  }

  /** Remove abandoned rooms; the main room always stays. */
  removeIdle(): void {
    // Now and then, so that a crash doesn't make a room in use look abandoned.
    this.touchConnected()
    const cutoff = this.now().subtract(ROOM_IDLE)
    for (const [code, room] of this.rooms) {
      const abandoned =
        code !== MAIN_ROOM &&
        !room.hub.clientCount &&
        Temporal.Instant.compare(room.lastActiveAt, cutoff) <= 0
      if (abandoned) this.remove(code)
    }
  }

  private removeOldestEmpty(): boolean {
    let oldest: { code: RoomCode; lastActiveAt: Temporal.Instant } | undefined
    for (const [code, { hub, lastActiveAt }] of this.rooms) {
      if (code === MAIN_ROOM || !hub.isEmpty) continue
      if (!oldest || Temporal.Instant.compare(lastActiveAt, oldest.lastActiveAt) < 0)
        oldest = { code, lastActiveAt }
    }
    if (oldest) this.remove(oldest.code)
    return !!oldest
  }

  private remove(code: RoomCode): void {
    this.rooms.delete(code)
    this.persist(() => this.store.delete(code))
  }

  /** Count a play in this month of the server's time zone. */
  private count(plays: PlayCounts, songId: string): void {
    const month = Temporal.Now.plainDateISO().toPlainYearMonth().toString()
    this.persist(() => plays.add(songId, month))
  }

  /** Write to the database. If that fails (e.g. a full disk) the party goes on in memory. */
  private persist(write: () => void): void {
    try {
      write()
    } catch (e) {
      console.error('Could not save to the database:', errorMessage(e))
    }
  }

  private add(code: RoomCode, settings?: SessionSettings): void {
    const now = this.now()
    const { state } = this.open(code, now, initialState(settings))
    this.persist(() => this.store.save(code, state, now))
  }

  private open(code: RoomCode, lastActiveAt: Temporal.Instant, state: SessionState): SessionHub {
    const { plays } = this
    const hub = new SessionHub(this.songs, {
      state,
      now: () => this.now().epochMilliseconds,
      onSave: (state) => {
        // A change that the server makes by itself, such as following a moved file, is no use of the room.
        const usedAt = hub.clientCount ? this.now() : this.rooms.get(code)!.lastActiveAt
        this.persist(() => this.store.save(code, state, usedAt))
      },
      onPlayed: plays && ((songId) => this.count(plays, songId)),
    })
    hub.setScan(this.scan)
    this.rooms.set(code, { hub, lastActiveAt })
    return hub
  }

  private touch(code: RoomCode, room: Room): void {
    room.lastActiveAt = this.now()
    this.persist(() => this.store.touch(code, room.lastActiveAt))
  }
}
