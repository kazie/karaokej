/** Types shared by the server and the browser clients. */

import type { RoomCode } from './rooms'

export interface Song {
  id: string
  title: string
  artist: string
  album: string
  /** Top-level library folder, e.g. `Anime`. */
  category: string
  /** The folder below `category`, e.g. `Ghibli`; `''` for songs directly in it. */
  subcategory: string
  /** Path relative to the library root. */
  path: string
  /** The format of its music, e.g. `WMA`, if browsers can't play that. */
  unplayable?: string
  /** Its file is gone from the library; the song is removed if it doesn't come back. */
  missing?: boolean
}

export interface QueueItem {
  id: string
  song: Song
  singer?: string
  addedAt: number
  /** Show the bouncing ball for this song (the singer's choice). */
  ball: boolean
}

/** Something the screen device should do to playback; `seq` increases so each is applied once. */
export type PlaybackRequest =
  | { seq: number; kind: 'restart' }
  | { seq: number; kind: 'seekBy'; deltaMs: number }
  /** Jump to the countdown before the next line, if in an instrumental gap. */
  | { seq: number; kind: 'skipGap' }

/** `Omit` for each member of a union separately. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A request before the session numbers it. */
export type NewPlaybackRequest = DistributiveOmit<PlaybackRequest, 'seq'>

/** How the sung color fills the lyrics: a smooth wipe, or whole syllables at once. */
export type HighlightMode = 'wipe' | 'instant'
export const HIGHLIGHT_MODES: readonly HighlightMode[] = ['wipe', 'instant']

/** Thickness of the lyrics' outline, relative to what the song asks for. */
export type OutlineWidth = 'thin' | 'normal' | 'thick' | 'extra'
export const OUTLINE_WIDTHS: readonly OutlineWidth[] = ['thin', 'normal', 'thick', 'extra']

/** Who decides whether lyrics are bold: the song, or always bold, which is easier to read from a distance. */
export type TextWeight = 'song' | 'bold'
export const TEXT_WEIGHTS: readonly TextWeight[] = ['song', 'bold']

/** How lyrics scroll: gliding all the time, or a whole line at a time. */
export type ScrollingMode = 'smooth' | 'lines'
export const SCROLLING_MODES: readonly ScrollingMode[] = ['smooth', 'lines']

/** Who decides which way lyrics move: the song (up, down, or still a page at a time), or always up. */
export type MotionMode = 'song' | 'up'
export const MOTION_MODES: readonly MotionMode[] = ['song', 'up']

/** How background pictures fit the screen: whole over a blurred copy, cropped, or stretched as in KaraFun. */
export type BackgroundFit = 'whole' | 'fill' | 'stretch'
export const BACKGROUND_FITS: readonly BackgroundFit[] = ['whole', 'fill', 'stretch']

/** Whether lines that have been sung are dimmed, or keep their color until they are gone, as in KaraFun. */
export type SungLinesMode = 'dim' | 'keep'
export const SUNG_LINES_MODES: readonly SungLinesMode[] = ['dim', 'keep']

/**
 * Whether several singers share the screen or get one part of it each. `together`
 * also gives them a part each in songs that would have them cover each other;
 * `overlap` lets lyrics pass through each other, as in KaraFun.
 */
export type SingersMode = 'together' | 'overlap' | 'apart'
export const SINGERS_MODES: readonly SingersMode[] = ['together', 'overlap', 'apart']

/** How songs look. A look sets all of these at once: see `LOOKS`. */
export interface Look {
  /** Show a verse's lines this long before they are sung; 0 shows them all the time. */
  leadInMs: number
  highlight: HighlightMode
  outline: OutlineWidth
  textWeight: TextWeight
  scrolling: ScrollingMode
  motion: MotionMode
  singers: SingersMode
  sungLines: SungLinesMode
  backgroundFit: BackgroundFit
  /** Show a bar and a countdown in the intro and in pauses at least this long; 0 never shows them. */
  pauseBarMs: number
}

/** A room's settings: how songs look, and how the room works. */
export interface SessionSettings extends Look {
  /** Skip long intros and interludes automatically, to the countdown. */
  autoSkipInterludes: boolean
  /** Pause between two songs, so the next singer can get ready; 0 for none, at most {@link MAX_BREAK_MS}. */
  breakMs: number
  /** Whether a skipped song is followed by that pause too. */
  breakAfterSkip: boolean
  /** Keep a small QR code on the screen during songs, so people can still join. */
  showQr: boolean
}

/** An hour; a longer pause is what holding a break is for. */
export const MAX_BREAK_MS = 60 * 60_000

/** Longest lead-in; for more, 0 shows the lyrics all the time. */
export const MAX_LEAD_IN_MS = 60_000

/** Shortest pause with room for a bar before the countdown, and the longest that a room can ask for. */
export const MIN_PAUSE_BAR_MS = 5000
export const MAX_PAUSE_BAR_MS = 60_000

/** Playback speeds offered on the remote. */
export const SPEED_STEPS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2] as const
export type SpeedStep = (typeof SPEED_STEPS)[number]

/** Step of the remote's rewind / fast-forward buttons. */
export const SEEK_STEP_MS = 10_000

/** `break`: between two songs; the first one in the queue is next. */
export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'break'

export interface ScanStatus {
  running: boolean
  done: number
  total: number
  songCount: number
  lastFinishedAt: number | null
  lastError: string | null
}

export interface SessionState {
  queue: QueueItem[]
  current: QueueItem | null
  status: PlaybackStatus
  positionMs: number
  durationMs: number
  /** Whether the current song has reached half its length, at any time since it started. */
  halfway: boolean
  /** The latest playback request for the screen device (restart, seek, skip). */
  request: PlaybackRequest | null
  /** Current song's playback speed; resets to 1 for each song. */
  playbackRate: number
  /** Whether the screen is in an interlude that can be skipped. */
  skippable: boolean
  /**
   * When the current break is over, as epoch milliseconds; null outside breaks,
   * and during one that is on hold until someone starts the next song.
   */
  breakEndsAt: number | null
  settings: SessionSettings
  screens: number
  /** The current song waits for the song library, which can't be reached. */
  waiting: boolean
  /** Why the song before this one could not be played. */
  lastError: string | null
  scan: ScanStatus
}

export type ClientRole = 'screen' | 'remote'

/** Commands any client (typically a phone) may send. */
export type RemoteCommand =
  | { type: 'hello'; role: ClientRole }
  /** Liveness check; the server answers with `pong`. */
  | { type: 'ping' }
  | { type: 'enqueue'; songId: string; singer?: string; ball?: boolean }
  | { type: 'remove'; itemId: string }
  | { type: 'move'; itemId: string; toIndex: number }
  | { type: 'playNow'; itemId: string }
  | { type: 'skip' }
  | { type: 'pause' }
  /** Keep a break going until `resume`. Not `pause`: one meant for a song that just ended must not do this. */
  | { type: 'holdBreak' }
  /** Continue the song, or end a break and start the next one. */
  | { type: 'resume' }
  | { type: 'restart' }
  | { type: 'seekBy'; deltaMs: number }
  | { type: 'skipInterlude' }
  | { type: 'setSpeed'; rate: number }
  /** Change some settings; the others keep their value. */
  | { type: 'updateSettings'; settings: Partial<SessionSettings> }
  | { type: 'setBall'; itemId: string; enabled: boolean }

/** Playback reports only screens may send. */
export type ScreenCommand =
  /** `durationMs` is 0 when the length is unknown. */
  | { type: 'loaded'; itemId: string; durationMs: number }
  /** The song can't be downloaded before the library is back. */
  | { type: 'waiting'; itemId: string }
  /** `skippable`: in an intro or interlude that "Skip to next verse" can jump over. */
  | { type: 'progress'; itemId: string; positionMs: number; skippable?: boolean }
  | { type: 'ended'; itemId: string }
  | { type: 'failed'; itemId: string; message: string }

export const SCREEN_COMMANDS: ReadonlySet<ClientCommand['type']> = new Set([
  'loaded',
  'waiting',
  'progress',
  'ended',
  'failed',
] satisfies ScreenCommand['type'][])

/** Messages a client sends over the WebSocket. */
export type ClientCommand = RemoteCommand | ScreenCommand

/** Messages the server sends over the WebSocket. */
export type ServerMessage =
  /** `serverTime` lets clients convert times in the state to their own clock. */
  | { type: 'state'; state: SessionState; serverTime: number }
  | { type: 'error'; message: string }
  | { type: 'pong' }

export interface SongPage {
  songs: Song[]
  total: number
  offset: number
  limit: number
}

export interface SubcategoryCount {
  /** `''` for songs directly in the category folder. */
  subcategory: string
  count: number
}

export interface CategoryCount {
  category: string
  count: number
  /** Its folders, only when it has any: songs directly in it count as `''`. */
  subcategories: SubcategoryCount[]
}

export interface ServerInfo {
  /** Configured public URL, or null to use the address the screen was opened on. */
  publicUrl: string | null
  /** This browser must enter the site password to create rooms, or to read the library outside a room. */
  needsPassword: boolean
}

/** The body of `POST /api/rooms`. */
export interface NewRoomRequest {
  /** Settings to start with; the defaults when omitted. */
  settings?: SessionSettings
}

/** The answer to `POST /api/rooms`. */
export interface NewRoom {
  room: RoomCode
}

export const WS_PATH = '/ws'

export const MAX_SINGER_LENGTH = 40
