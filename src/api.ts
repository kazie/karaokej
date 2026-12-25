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
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

/** Download a song, retrying network failures and server errors; 4xx (e.g. a deleted file) fails at once. */
export async function fetchSongFile(
  room: RoomCode,
  songId: string,
  signal?: AbortSignal,
  retryDelaysMs = SONG_RETRY_DELAYS_MS,
): Promise<ArrayBuffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`/api/songs/${encodeURIComponent(songId)}/file`, {
        signal,
        headers: fromRoom(room),
      })
      if (!res.ok) throw new HttpError(res.status, `Could not load song (${res.status})`)
      return await res.arrayBuffer()
    } catch (e) {
      const retryable = !(e instanceof HttpError && e.status < 500) && !signal?.aborted
      const delay = retryDelaysMs[attempt]
      if (!retryable || delay === undefined) throw e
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
