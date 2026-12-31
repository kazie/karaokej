import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchSongFile, remoteUrl, searchSongs } from '../src/api'
import { MAIN_ROOM, parseRoomCode } from '../src/shared/rooms'

afterEach(() => vi.unstubAllGlobals())

function captureFetch(): string[] {
  const urls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url)
      return new Response(JSON.stringify({ songs: [], total: 0, offset: 0, limit: 50 }))
    }),
  )
  return urls
}

describe('searchSongs', () => {
  it('omits the category for "all" but sends an empty one for the library root', async () => {
    const urls = captureFetch()
    await searchSongs(MAIN_ROOM, { q: '', category: null })
    await searchSongs(MAIN_ROOM, { category: '' })
    await searchSongs(MAIN_ROOM, { q: 'we are', category: 'Anime', offset: 50 })
    await searchSongs(MAIN_ROOM, { category: 'Anime', subcategory: 'Ghibli' })
    await searchSongs(MAIN_ROOM, { category: 'Anime', subcategory: '' })
    // A folder without its category means nothing.
    await searchSongs(MAIN_ROOM, { subcategory: 'Ghibli' })
    expect(urls).toEqual([
      '/api/songs?',
      '/api/songs?category=',
      '/api/songs?q=we+are&category=Anime&offset=50',
      '/api/songs?category=Anime&subcategory=Ghibli',
      '/api/songs?category=Anime&subcategory=',
      '/api/songs?',
    ])
  })
})

describe('remoteUrl', () => {
  const loc = (href: string) => new URL(href) as unknown as Location

  it('prefers the configured public URL', () => {
    expect(
      remoteUrl({ publicUrl: 'http://karaoke.lan' }, loc('http://localhost:5173/screen'), MAIN_ROOM),
    ).toBe('http://karaoke.lan/remote')
  })

  it('leads to the room', () => {
    const room = parseRoomCode('ABCD-EFGH')!
    expect(remoteUrl(null, loc('http://karaoke.lan/r/ABCDEFGH/screen'), room)).toBe(
      'http://karaoke.lan/r/ABCDEFGH/remote',
    )
  })

  it('falls back to the address the screen was opened on', () => {
    expect(remoteUrl({ publicUrl: null }, loc('http://karaoke.lan:3000/screen'), MAIN_ROOM)).toBe(
      'http://karaoke.lan:3000/remote',
    )
    expect(remoteUrl(null, loc('http://192.0.2.7:5173/screen'), MAIN_ROOM)).toBe(
      'http://192.0.2.7:5173/remote',
    )
  })
})

describe('fetchSongFile', () => {
  const ok = () => new Response(new Uint8Array([1, 2, 3]))

  it('retries network errors and server errors, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(ok())
    vi.stubGlobal('fetch', fetchMock)
    const bytes = await fetchSongFile(MAIN_ROOM, 'abc', undefined, { retryDelaysMs: [0, 0, 0] })
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('fails at once on a client error such as a deleted file', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 410 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, { retryDelaysMs: [0, 0] })).rejects.toThrow('410')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('gives up after the last retry', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, { retryDelaysMs: [0, 0] })).rejects.toThrow(
      'Failed to fetch',
    )
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stops retrying when aborted', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const pending = fetchSongFile(MAIN_ROOM, 'abc', controller.signal, { retryDelaysMs: [60_000] })
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  const status = (code: number) => new Response('', { status: code })
  const fetching = (...answers: (number | 'offline' | (() => Response))[]) => {
    const fetchMock = vi.fn()
    for (const answer of answers) {
      if (answer === 'offline') fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      else if (typeof answer === 'function') fetchMock.mockImplementationOnce(async () => answer())
      else fetchMock.mockResolvedValueOnce(answer === 200 ? ok() : status(answer))
    }
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('waits for a library that cannot be reached, however long it takes', async () => {
    // Also while the server is being restarted: nothing answers, or a proxy answers for it.
    const fetchMock = fetching(503, 503, 503, 503, 503, 'offline', 'offline', 502, 504, 502, 503, 200)
    const onWaiting = vi.fn()
    const bytes = await fetchSongFile(MAIN_ROOM, 'abc', undefined, { retryDelaysMs: [0, 0], onWaiting })
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]))
    expect(fetchMock).toHaveBeenCalledTimes(12)
    expect(onWaiting).toHaveBeenCalledTimes(6)
  })

  it('still gives up on a file that is gone, or cannot be opened, once the library is back', async () => {
    const options = { retryDelaysMs: [0, 0] }
    const gone = fetching(503, 410, 200)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, options)).rejects.toThrow('410')
    expect(gone).toHaveBeenCalledTimes(2)
    // The retries are counted from when the waiting is over.
    const locked = fetching(500, 500, 503, 500, 500, 500, 200)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, options)).rejects.toThrow('500')
    expect(locked).toHaveBeenCalledTimes(6)
  })

  it('gives up on a download that keeps breaking once the server has answered again', async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('cut')) }))
    for (const answers of [
      [broken, broken, broken, broken],
      [500, 'offline', 'offline', 'offline'] as const,
    ]) {
      const fetchMock = fetching(503, ...answers, 200)
      const options = { retryDelaysMs: [0, 0, 0] }
      await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, options)).rejects.toThrow()
      expect(fetchMock).toHaveBeenCalledTimes(5)
    }
  })

  it('stops waiting when aborted', async () => {
    const fetchMock = vi.fn(async () => status(503))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const onWaiting = vi.fn()
    const options = { retryDelaysMs: [60_000], onWaiting }
    const pending = fetchSongFile(MAIN_ROOM, 'abc', controller.signal, options)
    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
