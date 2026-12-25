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
    const bytes = await fetchSongFile(MAIN_ROOM, 'abc', undefined, [0, 0, 0])
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('fails at once on a client error such as a deleted file', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 410 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, [0, 0])).rejects.toThrow('410')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('gives up after the last retry', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchSongFile(MAIN_ROOM, 'abc', undefined, [0, 0])).rejects.toThrow('Failed to fetch')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stops retrying when aborted', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const pending = fetchSongFile(MAIN_ROOM, 'abc', controller.signal, [60_000])
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
