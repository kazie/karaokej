import type { CategoryCount, NewRoom, NewRoomRequest, ServerInfo, SongPage } from './shared/protocol'
import { ROOM_HEADER, roomPath, type RoomCode } from './shared/rooms'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) throw new HttpError(res.status, `${res.status} ${res.statusText}`)
  return (await res.json()) as T
}

/** Shows the server which room is asking; it only opens the library to rooms when the site has a password. */
const fromRoom = (room: RoomCode) => ({ [ROOM_HEADER]: room })

export const getInfo = () => getJson<ServerInfo>('/api/info')

export async function createRoom(request: NewRoomRequest): Promise<RoomCode> {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }
  return (await getJson<NewRoom>('/api/rooms', init)).room
}

/** Enter the site password; the browser is then remembered. Returns whether it was right. */
export async function login(password: string): Promise<boolean> {
  const res = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ password }) })
  if (!res.ok && res.status !== 401) throw new Error(`${res.status} ${res.statusText}`)
  return res.ok
}

export const getCategories = (room: RoomCode) =>
  getJson<CategoryCount[]>('/api/categories', { headers: fromRoom(room) })

export function searchSongs(
  room: RoomCode,
  params: {
    q?: string
    /** `null`/omitted for all categories; `''` for songs in the library root. */
    category?: string | null
    /** Only with a category: `null`/omitted for the whole folder; `''` for songs directly in it. */
    subcategory?: string | null
    offset?: number
    limit?: number
  },
  signal?: AbortSignal,
): Promise<SongPage> {
  const query = new URLSearchParams()
  if (params.q) query.set('q', params.q)
  if (params.category != null) {
    query.set('category', params.category)
    if (params.subcategory != null) query.set('subcategory', params.subcategory)
  }
  if (params.offset) query.set('offset', String(params.offset))
  if (params.limit) query.set('limit', String(params.limit))
  return getJson<SongPage>(`/api/songs?${query}`, { signal, headers: fromRoom(room) })
}

/** Waits between download attempts; a short Wi-Fi drop shouldn't skip the song. */
export const SONG_RETRY_DELAYS_MS = [1_000, 3_000, 7_000]

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  // Waiting for the library can take very many of these, so none may leave its listener behind.
  const over = new AbortController()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', abort, { once: true, signal: over.signal })
  }).finally(() => over.abort())
}

/** What can answer while the server is being restarted: nothing, or a proxy in front of it. */
const isAway = (status: number | null) => status === null || status === 502 || status === 504

export interface FetchSongOptions {
  /** The waits between attempts. While waiting for the library, the last one repeats. */
  retryDelaysMs?: number[]
  /** Called each time the server says that the song library can't be reached. */
  onWaiting?: () => void
}

/**
 * Download a song, retrying network failures and server errors; 4xx (e.g. a deleted file) fails at once.
 * A 503 means that the library can't be reached: then the song is waited for, until aborted.
 */
export async function fetchSongFile(
  room: RoomCode,
  songId: string,
  signal?: AbortSignal,
  { retryDelaysMs = SONG_RETRY_DELAYS_MS, onWaiting }: FetchSongOptions = {},
): Promise<ArrayBuffer> {
  let waiting = false
  let failures = 0
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`/api/songs/${encodeURIComponent(songId)}/file`, {
        signal,
        headers: fromRoom(room),
      })
      // Only the server's own answer says whether the library is still out of reach; a proxy's doesn't.
      if (!isAway(res.status)) waiting = res.status === 503
      if (!res.ok) throw new HttpError(res.status, `Could not load song (${res.status})`)
      return await res.arrayBuffer()
    } catch (e) {
      if (signal?.aborted) throw e
      const status = e instanceof HttpError ? e.status : null
      let delay: number | undefined
      if (waiting) {
        if (status === 503) onWaiting?.()
        failures = 0
        delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)]
      } else if (status === null || status >= 500) {
        delay = retryDelaysMs[failures++]
      }
      if (delay === undefined) throw e
      await sleep(delay, signal)
    }
  }
}

/** Where phones reach the app: the configured public URL, else the address this page was opened on. */
export const baseUrl = (info: Pick<ServerInfo, 'publicUrl'> | null, location: Location): string =>
  info?.publicUrl ?? location.origin

/** The URL phones should open to join `room`. */
export const remoteUrl = (
  info: Pick<ServerInfo, 'publicUrl'> | null,
  location: Location,
  room: RoomCode,
): string => baseUrl(info, location) + roomPath(room, 'remote')
