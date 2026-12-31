import { randomUUID } from 'node:crypto'
import {
  MAX_SINGER_LENGTH,
  SCREEN_COMMANDS,
  type ClientCommand,
  type ClientRole,
  type QueueItem,
  type ScanStatus,
  type ServerMessage,
  type SessionState,
} from '../src/shared/protocol'
import { initialState, reduce, type SessionAction } from '../src/shared/session'
import { readSettings } from '../src/shared/settings'
import { needsSaving } from './roomStore'
import { toSong, type SongRepository } from './songs'

export interface HubClient {
  role: ClientRole
  /** Receives a serialized {@link ServerMessage}. */
  send: (json: string) => void
}

export class CommandError extends Error {}

const serialize = (message: ServerMessage): string => JSON.stringify(message)

const str = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || v === '') throw new CommandError(`Missing ${field}`)
  return v
}
const bool = (v: unknown, field: string): boolean => {
  if (typeof v !== 'boolean') throw new CommandError(`Invalid ${field}`)
  return v
}
const num = (v: unknown, field: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CommandError(`Invalid ${field}`)
  return v
}
/** Validate an optional field: absent is fine, present must pass `check`. */
const optional = <T>(v: unknown, check: (v: unknown, field: string) => T, field: string): T | undefined =>
  v === undefined ? undefined : check(v, field)

/** Validate an untrusted message into a ClientCommand. */
export function parseCommand(raw: string): ClientCommand {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(raw) as Record<string, unknown>
  } catch {
    throw new CommandError('Invalid JSON')
  }
  if (typeof msg !== 'object' || msg === null) throw new CommandError('Invalid message')
  switch (msg.type) {
    case 'hello':
      if (msg.role !== 'screen' && msg.role !== 'remote') throw new CommandError('Invalid role')
      return { type: 'hello', role: msg.role }
    case 'enqueue':
      return {
        type: 'enqueue',
        songId: str(msg.songId, 'songId'),
        singer: typeof msg.singer === 'string' ? msg.singer : undefined,
        ball: optional(msg.ball, bool, 'ball'),
      }
    case 'remove':
    case 'playNow':
    case 'ended':
      return { type: msg.type, itemId: str(msg.itemId, 'itemId') }
    case 'move':
      return { type: 'move', itemId: str(msg.itemId, 'itemId'), toIndex: num(msg.toIndex, 'toIndex') }
    case 'seekBy':
      return { type: 'seekBy', deltaMs: num(msg.deltaMs, 'deltaMs') }
    case 'setSpeed':
      return { type: 'setSpeed', rate: num(msg.rate, 'rate') }
    case 'updateSettings': {
      const { valid, invalid } = readSettings(msg.settings)
      if (invalid.length) throw new CommandError(`Invalid ${invalid.join(', ')}`)
      return { type: 'updateSettings', settings: valid }
    }
    case 'setBall':
      return { type: 'setBall', itemId: str(msg.itemId, 'itemId'), enabled: bool(msg.enabled, 'enabled') }
    case 'ping':
    case 'skipInterlude':
    case 'skip':
    case 'pause':
    case 'holdBreak':
    case 'resume':
    case 'restart':
      return { type: msg.type }
    case 'loaded':
      return {
        type: 'loaded',
        itemId: str(msg.itemId, 'itemId'),
        durationMs: num(msg.durationMs, 'durationMs'),
      }
    case 'progress':
      return {
        type: 'progress',
        itemId: str(msg.itemId, 'itemId'),
        positionMs: num(msg.positionMs, 'positionMs'),
        skippable: optional(msg.skippable, bool, 'skippable'),
      }
    case 'failed':
      return {
        type: 'failed',
        itemId: str(msg.itemId, 'itemId'),
        message: String(msg.message ?? 'unknown error'),
      }
    default:
      throw new CommandError(`Unknown command ${String(msg.type)}`)
  }
}

/** The current item, if it is past its middle. */
const itemPastMiddle = ({ current, positionMs, durationMs }: SessionState): QueueItem | null =>
  durationMs > 0 && positionMs >= durationMs / 2 ? current : null

export interface SessionHubOptions {
  /** The session to continue, e.g. from before a restart. */
  state?: SessionState
  /** Called when something worth keeping across restarts has changed. */
  onSave?: (state: SessionState) => void
  /** Called once for each turn in the queue whose song has reached its middle, or has ended. */
  onPlayed?: (songId: string) => void
  newId?: () => string
  now?: () => number
}

/** Owns one room's session and fans state out to every client connected to it. */
export class SessionHub {
  state: SessionState
  private readonly clients = new Set<HubClient>()
  private readonly onSave: SessionHubOptions['onSave']
  private readonly onPlayed: SessionHubOptions['onPlayed']
  /** The queue item last reported as played. An item that has left the current place never returns to it. */
  private playedId: string | null
  private readonly newId: () => string
  private readonly now: () => number
  private breakTimer: NodeJS.Timeout | undefined

  constructor(
    private readonly songs: SongRepository,
    { state = initialState(), onSave, onPlayed, newId = randomUUID, now = Date.now }: SessionHubOptions = {},
  ) {
    this.onSave = onSave
    this.onPlayed = onPlayed
    // Restored past the middle: it was reported before the restart.
    this.playedId = itemPastMiddle(state)?.id ?? null
    this.newId = newId
    this.now = now
    this.state = state
    this.scheduleBreakEnd()
  }

  get clientCount(): number {
    return this.clients.size
  }

  /** Nobody is connected and no song is playing or waiting. */
  get isEmpty(): boolean {
    return !this.clients.size && !this.state.current && !this.state.queue.length
  }

  connect(send: HubClient['send']): HubClient {
    const client: HubClient = { role: 'remote', send }
    this.clients.add(client)
    send(this.stateMessage())
    return client
  }

  disconnect(client: HubClient): void {
    if (this.clients.delete(client) && client.role === 'screen') this.syncScreens()
  }

  handle(client: HubClient, raw: string): void {
    try {
      this.execute(client, parseCommand(raw))
    } catch (e) {
      if (!(e instanceof CommandError)) throw e
      client.send(serialize({ type: 'error', message: e.message }))
    }
  }

  execute(client: HubClient, command: ClientCommand): void {
    if (command.type === 'hello') {
      client.role = command.role
      this.syncScreens()
      return
    }
    if (command.type === 'ping') {
      client.send(serialize({ type: 'pong' }))
      return
    }
    if (SCREEN_COMMANDS.has(command.type) && client.role !== 'screen') {
      throw new CommandError(`Only screens may send ${command.type}`)
    }
    if (command.type === 'enqueue') {
      const row = this.songs.byId(command.songId)
      if (!row) throw new CommandError('Song not found')
      // A phone can still show a list from before the scan that found this.
      if (row.missing_since !== null) throw new CommandError('The file of that song is missing')
      const singer = command.singer?.trim().slice(0, MAX_SINGER_LENGTH) || undefined
      this.dispatch({
        type: 'enqueue',
        item: {
          id: this.newId(),
          song: toSong(row),
          singer,
          addedAt: this.now(),
          ball: command.ball ?? true,
        },
      })
      return
    }
    this.dispatch(command)
  }

  setScan(scan: ScanStatus): void {
    this.dispatch({ type: 'scan', scan })
  }

  dispatch(action: SessionAction): void {
    const next = reduce(this.state, action, this.now())
    if (next === this.state) return
    const previous = this.state
    this.state = next
    // With nothing counting, there is nothing to tell and no reason to save for it.
    const item = this.onPlayed && (action.type === 'ended' ? previous.current : itemPastMiddle(next))
    const played = item && item.id !== this.playedId ? item : null
    if (played) this.playedId = played.id
    // Saved also when played: a restart must find the position past the middle, or it would report the item again.
    if (played || needsSaving(previous, next)) this.onSave?.(next)
    if (played) this.onPlayed?.(played.song.id)
    if (next.breakEndsAt !== previous.breakEndsAt) this.scheduleBreakEnd()
    if (!this.clients.size) return
    // Serialize once for all clients.
    const json = this.stateMessage()
    for (const client of this.clients) client.send(json)
  }

  private stateMessage(): string {
    return serialize({ type: 'state', state: this.state, serverTime: this.now() })
  }

  /** Start the next song when the current break is over; at once if that was during a restart. */
  private scheduleBreakEnd(): void {
    clearTimeout(this.breakTimer)
    const { breakEndsAt } = this.state
    if (breakEndsAt === null) return
    this.breakTimer = setTimeout(() => this.dispatch({ type: 'breakOver' }), breakEndsAt - this.now())
  }

  private syncScreens(): void {
    const count = [...this.clients].filter((c) => c.role === 'screen').length
    if (count !== this.state.screens) this.dispatch({ type: 'screens', count })
  }
}
