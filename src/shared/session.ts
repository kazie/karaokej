import {
  SPEED_STEPS,
  type SessionSettings,
  type SpeedStep,
  type ClientCommand,
  type NewPlaybackRequest,
  type PlaybackRequest,
  type QueueItem,
  type ScanStatus,
  type SessionState,
  type Song,
} from './protocol'
import { DEFAULT_SETTINGS, hasSettings } from './settings'

/** Reducer actions: client commands, with `enqueue` carrying a resolved queue item, plus server events. */
export type SessionAction =
  | Exclude<ClientCommand, { type: 'hello' | 'ping' | 'enqueue' }>
  | { type: 'enqueue'; item: QueueItem }
  /** The current break has lasted its time. */
  | { type: 'breakOver' }
  | { type: 'screens'; count: number }
  /** Files have been renamed or moved, which gives their songs new ids; by the old one. */
  | { type: 'moved'; songs: ReadonlyMap<string, Song> }
  | { type: 'scan'; scan: ScanStatus }

export const initialScan: ScanStatus = {
  running: false,
  done: 0,
  total: 0,
  songCount: 0,
  lastFinishedAt: null,
  lastError: null,
}

export function initialState(settings: SessionSettings = DEFAULT_SETTINGS): SessionState {
  return {
    queue: [],
    current: null,
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    halfway: false,
    request: null,
    playbackRate: 1,
    skippable: false,
    breakEndsAt: null,
    settings,
    screens: 0,
    waiting: false,
    lastError: null,
    scan: initialScan,
  }
}

function start(state: SessionState, item: QueueItem | null, queue: QueueItem[]): SessionState {
  return {
    ...state,
    queue,
    current: item,
    status: item ? 'loading' : 'idle',
    positionMs: 0,
    durationMs: 0,
    halfway: false,
    playbackRate: 1,
    skippable: false,
    breakEndsAt: null,
    waiting: false,
    // After a break, the song before this one is still the one that failed.
    lastError: state.status === 'break' ? state.lastError : null,
  }
}

/** Longest single seek accepted, in either direction. */
const MAX_SEEK_MS = 10 * 60_000

/** The nearest offered speed. */
export function snapSpeed(rate: number): SpeedStep {
  return SPEED_STEPS.reduce<SpeedStep>(
    (best, step) => (Math.abs(step - rate) < Math.abs(best - rate) ? step : best),
    1,
  )
}

/** Number a new request after `previous`, so the screen applies each one once. */
export function nextRequest(previous: PlaybackRequest | null, req: NewPlaybackRequest): PlaybackRequest {
  return { ...req, seq: (previous?.seq ?? 0) + 1 }
}

/**
 * Queue a playback request for the screen, if a song is playing or paused.
 * While it loads there is nothing to seek yet, and the screen would not apply it.
 * The screen reports the new position right after applying it.
 */
function request(state: SessionState, req: NewPlaybackRequest): SessionState {
  if (!state.current || state.status === 'loading') return state
  return { ...state, request: nextRequest(state.request, req) }
}

function setBall(item: QueueItem, itemId: string, enabled: boolean): QueueItem {
  return item.id === itemId && item.ball !== enabled ? { ...item, ball: enabled } : item
}

/** The item with its song's new place, if that moved. The item keeps its own id. */
function follow(item: QueueItem, songs: ReadonlyMap<string, Song>): QueueItem {
  const song = songs.get(item.song.id)
  return song ? { ...item, song } : item
}

/** Change the current and queued items; the same state if `update` returns every one as it was. */
function updateItems(state: SessionState, update: (item: QueueItem) => QueueItem): SessionState {
  const current = state.current && update(state.current)
  const queue = state.queue.map(update)
  const changed = current !== state.current || queue.some((i, n) => i !== state.queue[n])
  return changed ? { ...state, current, queue } : state
}

function advance(state: SessionState): SessionState {
  const [next = null, ...rest] = state.queue
  return start(state, next, rest)
}

/** Take a break before the next song, if there is one and the room wants breaks. */
function takeBreak(state: SessionState, now: number): SessionState {
  const { breakMs } = state.settings
  if (!breakMs || !state.queue.length) return advance(state)
  return { ...start(state, null, state.queue), status: 'break', breakEndsAt: now + breakMs }
}

/** Leave the current song because someone chose to. */
const skip = (state: SessionState, now: number): SessionState =>
  state.settings.breakAfterSkip ? takeBreak(state, now) : advance(state)

const isCurrent = (state: SessionState, itemId: string) => state.current?.id === itemId

/** Pure session reducer; `now` is the time of the action. Returns the same object when nothing changed. */
export function reduce(state: SessionState, action: SessionAction, now: number): SessionState {
  switch (action.type) {
    case 'enqueue': {
      const queue = [...state.queue, action.item]
      return state.status === 'idle' ? advance({ ...state, queue }) : { ...state, queue }
    }
    case 'remove': {
      if (isCurrent(state, action.itemId)) return skip(state, now)
      const queue = state.queue.filter((i) => i.id !== action.itemId)
      if (queue.length === state.queue.length) return state
      // Nothing left to wait for.
      if (state.status === 'break' && !queue.length) return start(state, null, queue)
      return { ...state, queue }
    }
    case 'move': {
      const from = state.queue.findIndex((i) => i.id === action.itemId)
      if (from < 0) return state
      const queue = [...state.queue]
      const [item] = queue.splice(from, 1)
      const to = Math.max(0, Math.min(queue.length, Math.trunc(action.toIndex)))
      queue.splice(to, 0, item!)
      return { ...state, queue }
    }
    case 'playNow': {
      const item = state.queue.find((i) => i.id === action.itemId)
      if (!item) return state
      return start(
        state,
        item,
        state.queue.filter((i) => i !== item),
      )
    }
    case 'skip':
      return state.current ? skip(state, now) : state
    case 'pause':
      return state.status === 'playing' ? { ...state, status: 'paused' } : state
    case 'holdBreak':
      return state.breakEndsAt === null ? state : { ...state, breakEndsAt: null }
    case 'resume':
      if (state.status === 'break') return advance(state)
      return state.status === 'paused' ? { ...state, status: 'playing' } : state
    case 'restart': {
      const asked = request(state, { kind: 'restart' })
      // At once: a screen that has yet to load the song starts at this position, and skips the request.
      return asked === state ? state : { ...asked, positionMs: 0 }
    }
    case 'seekBy':
      return request(state, {
        kind: 'seekBy',
        deltaMs: Math.max(-MAX_SEEK_MS, Math.min(MAX_SEEK_MS, Math.trunc(action.deltaMs))),
      })
    case 'skipInterlude':
      return state.skippable ? request(state, { kind: 'skipGap' }) : state
    case 'setSpeed': {
      if (!state.current) return state
      const playbackRate = snapSpeed(action.rate)
      return playbackRate === state.playbackRate ? state : { ...state, playbackRate }
    }
    case 'updateSettings':
      return hasSettings(state.settings, action.settings)
        ? state
        : { ...state, settings: { ...state.settings, ...action.settings } }
    case 'setBall':
      return updateItems(state, (i) => setBall(i, action.itemId, action.enabled))
    case 'moved':
      return updateItems(state, (i) => follow(i, action.songs))
    case 'loaded':
      if (!isCurrent(state, action.itemId) || state.status !== 'loading') return state
      return { ...state, status: 'playing', durationMs: action.durationMs, waiting: false }
    case 'waiting':
      // Not once it is loaded: another screen may still be trying.
      if (!isCurrent(state, action.itemId) || state.status !== 'loading' || state.waiting) return state
      return { ...state, waiting: true }
    case 'progress': {
      if (!isCurrent(state, action.itemId)) return state
      const { positionMs, skippable = false } = action
      const halfway = state.halfway || (state.durationMs > 0 && positionMs >= state.durationMs / 2)
      return { ...state, positionMs, skippable, halfway }
    }
    case 'ended':
      return isCurrent(state, action.itemId) ? takeBreak(state, now) : state
    case 'breakOver':
      return state.breakEndsAt === null ? state : advance(state)
    case 'failed':
      if (!isCurrent(state, action.itemId)) return state
      return {
        ...takeBreak(state, now),
        lastError: `Could not play “${state.current!.song.title}”: ${action.message}`,
      }
    case 'screens':
      // With no screen left, nothing is waiting. One that comes back says so again.
      return { ...state, screens: action.count, waiting: state.waiting && action.count > 0 }
    case 'scan':
      return { ...state, scan: action.scan }
  }
}
