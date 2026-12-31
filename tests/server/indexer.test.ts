import { appendFileSync, chmodSync, readFileSync, Dir, symlinkSync, utimesSync, type Dirent } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type Database } from '../../server/db/database'
import { Indexer, songId, type IndexerOptions } from '../../server/indexer'
import { PlayCounts } from '../../server/plays'
import { cleanLog } from '../../server/reports'
import { parseSearch, SongRepository, type SongRow } from '../../server/songs'
import { buildKfn } from '../../src/kfn/buildKfn'
import { CUT_IN_LIST, KfnEntryType, parseKfnDirectory } from '../../src/kfn/parseKfn'
import { AVI, kfnBytes, MP3, storedPlays, tempLibrary, isRoot, WEEK, withMode } from './helpers'

let lib: ReturnType<typeof tempLibrary>
let db: Database
let songs: SongRepository

beforeEach(() => {
  lib = tempLibrary()
  db = openDb(':memory:')
  songs = new SongRepository(db)
  lib.write('Anime/O/ONE PIECE - We Are!.kfn', kfnBytes('We Are!', 'Kitadani Hiroshi', 'ONE PIECE'))
  lib.write('Anime/P/Pokémon.kfn', kfnBytes('Pokémon Theme', 'Iwasaki Hiromi', 'Pocket Monsters'))
  lib.write('Övrigt/Kväll.KFN', kfnBytes('Kväll', 'Någon'))
  lib.write('Övrigt/broken.kfn', 'not a kfn file')
  lib.write('Övrigt/notes.txt', 'ignore me')
  lib.write('root.kfn', kfnBytes(''))
})

afterEach(() => {
  vi.restoreAllMocks()
  lib.cleanup()
})

const indexer = (options: Partial<IndexerOptions> = {}) =>
  new Indexer({ db, songs, root: lib.root, concurrency: 2, missingPeriod: WEEK, ...options })
/** For scans that remove a deleted song at once. */
const atOnce = { missingPeriod: Temporal.Duration.from({ seconds: 0 }) }
const rows = () => db.prepare('SELECT * FROM songs ORDER BY path').all()

const KVALL = 'Övrigt/Kväll.KFN'
const POKEMON = 'Anime/P/Pokémon.kfn'
let clock: Temporal.Instant

/** Two times that a file can be given. */
const OLD = new Date('2024-01-01T00:00:00Z')
const NEW = new Date('2025-01-01T00:00:00Z')
const put = (path: string, data: Uint8Array | string, time: Date) => {
  lib.write(path, data)
  lib.touch(path, time)
}

beforeEach(() => {
  clock = Temporal.Instant.from('2026-01-01T00:00:00Z')
})

const wait = (time: Temporal.DurationLike) => {
  clock = clock.add(time)
}
const later = { now: () => clock }
/** A scan by the test clock. */
const scan = (options: Partial<IndexerOptions> = {}) => indexer({ ...later, ...options }).scan()

/** Scan while a file or folder has other permissions. */
function scanWithMode(path: string, mode: number, options?: Partial<IndexerOptions>) {
  return withMode(join(lib.root, path), mode, () => indexer(options).scan())
}

/** Make reading a folder fail after its first entry, as long as `fails` says so. */
function failReading(fails: (folder: string) => boolean, code: string) {
  const read = Dir.prototype[Symbol.asyncIterator]
  const spy = vi.spyOn(Dir.prototype, Symbol.asyncIterator)
  spy.mockImplementation(async function* (this: Dir): AsyncGenerator<Dirent, undefined> {
    for await (const entry of read.call(this)) {
      yield entry
      if (fails(this.path)) throw Object.assign(new Error(code), { code })
    }
    return undefined
  })
}

type Read = (
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number,
) => Promise<{ bytesRead: number; buffer: Uint8Array }>

/** Read files as a badly behaved mount would. */
async function mockReads(change: (read: Read) => Read) {
  const handle = await open(join(lib.root, 'root.kfn'))
  const fileHandle = Object.getPrototypeOf(handle) as { read: Read }
  await handle.close()
  const { read } = fileHandle
  vi.spyOn(fileHandle, 'read').mockImplementation(function (this: object, ...args) {
    return change(read.bind(this))(...args)
  })
}

/** A song of more than 64 KiB, its music after that. */
const longKfn = (title: string) =>
  buildKfn({
    header: { TITL: title, SORC: '1,I,a.mp3' },
    entries: [
      { name: 'cover.jpg', type: KfnEntryType.Image, data: new Uint8Array(70_000) },
      { name: 'a.mp3', type: KfnEntryType.Music, data: MP3 },
    ],
  })

const itAsUser = it.skipIf(isRoot)

const scans = () => db.prepare('SELECT * FROM scans ORDER BY id').all()
const lastScan = () => scans().at(-1)!

describe('Indexer', () => {
  it('indexes .kfn files with metadata, categories and fallbacks', async () => {
    const result = await indexer().scan()
    expect(result).toMatchObject({ found: 5, added: 5, removed: 0, unchanged: 0 })
    expect(songs.count()).toBe(5)

    const row = songs.byId(songId('Anime/O/ONE PIECE - We Are!.kfn'))!
    expect(row).toMatchObject({
      title: 'We Are!',
      artist: 'Kitadani Hiroshi',
      category: 'Anime',
      error: null,
    })

    const broken = songs.byId(songId('Övrigt/broken.kfn'))!
    expect(broken).toMatchObject({ title: 'broken', category: 'Övrigt' })
    expect(broken.error).toMatch(/KFNB/)

    expect(songs.byId(songId('root.kfn'))).toMatchObject({ title: 'root', category: '' })
    expect(songs.categories()).toEqual([
      { category: '', count: 1, subcategories: [] },
      {
        category: 'Anime',
        count: 2,
        subcategories: [
          { subcategory: 'O', count: 1 },
          { subcategory: 'P', count: 1 },
        ],
      },
      // Only songs directly in the folder: no folders to pick from.
      { category: 'Övrigt', count: 2, subcategories: [] },
    ])
  })

  it('re-indexes incrementally: skips unchanged, updates changed, prunes deleted', async () => {
    await indexer().scan()
    lib.write('Anime/P/Pokémon.kfn', kfnBytes('Pokémon Theme (TV size)', 'Iwasaki Hiromi'))
    utimesSync(join(lib.root, 'Anime/P/Pokémon.kfn'), new Date(), new Date(Date.now() + 5000))
    lib.remove('Övrigt/broken.kfn')
    lib.write('New/Song.kfn', kfnBytes('Brand New'))

    const result = await indexer(atOnce).scan()
    expect(result).toMatchObject({ found: 5, added: 1, updated: 1, removed: 1, unchanged: 3 })
    expect(songs.byId(songId('Anime/P/Pokémon.kfn'))?.title).toBe('Pokémon Theme (TV size)')
    expect(songs.byId(songId('Övrigt/broken.kfn'))).toBeUndefined()
    expect(songs.search({ q: 'tv size' }).songs.map((s) => s.title)).toEqual(['Pokémon Theme (TV size)'])
  })

  it('marks songs with music that browsers cannot play, whatever its name says', async () => {
    const wma = Uint8Array.of(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)
    const withMusic = (title: string, source: string, music: [string, number, Uint8Array][]) =>
      buildKfn({
        header: { TITL: title, SORC: source },
        key: new TextEncoder().encode('0123456789abcdef'),
        entries: [
          // A long name, for the directory not to fit in the first read.
          { name: 'x'.repeat(70_000), type: KfnEntryType.Image, data: new Uint8Array(40) },
          ...music.map(([name, type, data]) => ({ name, type, data, encrypt: true })),
        ],
      })
    const { Music, Video } = KfnEntryType
    lib.write('Old/avi.kfn', kfnBytes('Old AVI', '', '', AVI))
    lib.write('Old/named.kfn', withMusic('Old named', '1,I,b.mp3', [['b.mp3', Video, wma]]))
    lib.write('Old/only.kfn', withMusic('Old only', '', [['a.mp3', Music, wma]]))
    // Song.ini may name the other one, so this could play.
    lib.write(
      'Old/unclear.kfn',
      withMusic('Old unclear', '1,I,a.wma', [
        ['a.wma', Music, wma],
        ['b.mp3', Music, MP3],
      ]),
    )
    // Copied halfway.
    lib.write('Old/cut.kfn', withMusic('Old, cut', '', [['a.mp3', Music, wma]]).subarray(0, -5))
    await indexer().scan()
    const { songs: found } = songs.search({ category: 'Old' })
    expect(found.map((s) => [s.title, s.unplayable])).toEqual([
      ['Old AVI', 'AVI'],
      ['Old named', 'WMA'],
      ['Old only', 'WMA'],
      ['Old unclear', undefined],
      ['Old, cut', undefined],
    ])
    expect(songs.search({ q: 'pokemon' }).songs[0]!.unplayable).toBeUndefined()

    // Converted, it plays.
    lib.write('Old/avi.kfn', kfnBytes('Old AVI, converted'))
    await indexer().scan()
    expect(songs.search({ q: 'converted' }).songs[0]!.unplayable).toBeUndefined()
  })

  // Root ignores file permissions, so this can only be tested as a normal user.
  itAsUser('tries again later when a file cannot be read just now', async () => {
    const abs = lib.write('Net/song.kfn', kfnBytes('Known title'))
    await indexer().scan()
    lib.write('Net/song.kfn', kfnBytes('Converted title'))
    const added = lib.write('Net/added.kfn', kfnBytes('Added title'))
    const titles = () => songs.search({ category: 'Net' }).songs.map((s) => s.title)
    for (const f of [abs, added]) chmodSync(f, 0o000)
    await indexer().scan()
    expect(titles()).toEqual(['added', 'Known title'])
    for (const f of [abs, added]) chmodSync(f, 0o644)
    await indexer().scan()
    expect(titles()).toEqual(['Added title', 'Converted title'])
  })

  it('keeps every row when parallel workers flush batches', async () => {
    for (let i = 0; i < 40; i++) lib.write(`Bulk/${i}.kfn`, kfnBytes(`Bulk ${i}`))
    const result = await indexer({ concurrency: 6, batchSize: 3 }).scan()
    expect(result.found).toBe(45)
    expect(songs.count()).toBe(45)
  })

  // Root ignores directory permissions, so this can only be tested as a normal user.
  itAsUser('skips unreadable subdirectories instead of failing', async () => {
    lib.write('lost+found/hidden.kfn', kfnBytes('Hidden'))
    expect(await scanWithMode('lost+found', 0o000)).toMatchObject({ found: 5, added: 5 })
    expect(songs.count()).toBe(5)
    // No known song is missing because of it, so it isn't worth a warning.
    expect(await scanWithMode('lost+found', 0o000)).toMatchObject({ unchanged: 5, kept: 0, unreadable: [] })
  })

  itAsUser.each([
    { what: 'a folder', folder: 'Anime', mode: 0o000, unreadable: ['Anime'] },
    // With 444, what is in the folder is listed, but can't be looked at.
    { what: 'subfolders', folder: 'Anime', mode: 0o444, unreadable: ['Anime/O', 'Anime/P'] },
    { what: 'files', folder: 'Övrigt', mode: 0o444, unreadable: ['Övrigt/Kväll.KFN', 'Övrigt/broken.kfn'] },
  ])('keeps songs while $what cannot be read', async ({ folder, mode, unreadable }) => {
    await indexer().scan()
    const before = rows()
    expect(await scanWithMode(folder, mode)).toEqual({
      found: 3,
      added: 0,
      updated: 0,
      moved: 0,
      removed: 0,
      missing: 0,
      back: 0,
      unchanged: 3,
      kept: 2,
      unreadable,
    })
    expect(rows()).toEqual(before)
    expect(await indexer().scan()).toMatchObject({ added: 0, unchanged: 5, kept: 0, unreadable: [] })
  })

  itAsUser('still removes deleted songs while a folder is unreadable', async () => {
    const target = lib.write('target', kfnBytes('Linked'))
    symlinkSync(target, join(lib.root, 'Övrigt/link.kfn'))
    // Not inside `Anime`, though it starts the same.
    lib.write('Anime 2/x.kfn', kfnBytes('X'))
    await indexer().scan()
    for (const path of ['Övrigt/broken.kfn', 'target', 'Anime 2/x.kfn']) lib.remove(path)
    expect(await scanWithMode('Anime', 0o000, atOnce)).toMatchObject({
      removed: 3,
      kept: 2,
      unreadable: ['Anime'],
    })
    expect(songs.search({ category: 'Övrigt' }).songs.map((s) => s.title)).toEqual(['Kväll'])
  })

  itAsUser('keeps songs when a new link leads to their unreadable folder', async () => {
    const elsewhere = tempLibrary()
    try {
      elsewhere.write('song.kfn', kfnBytes('Elsewhere'))
      symlinkSync(elsewhere.root, join(lib.root, 'Link'))
      await indexer().scan()
      // The scan gets to this one first: it reads folders before the links next to them.
      symlinkSync(elsewhere.root, join(lib.root, 'Anime/Link'))
      expect(await scanWithMode('Link', 0o444)).toMatchObject({ removed: 0, kept: 1 })
      expect(songs.byId(songId('Link/song.kfn'))).toBeDefined()
    } finally {
      elsewhere.cleanup()
    }
  })

  // The error is over at once, so only the walk can know which songs it was about.
  it('keeps songs when a new link to their folder fails to be read once', async () => {
    const elsewhere = tempLibrary()
    try {
      elsewhere.write('song.kfn', kfnBytes('Elsewhere'))
      symlinkSync(elsewhere.root, join(lib.root, 'Link'))
      await indexer().scan()
      symlinkSync(elsewhere.root, join(lib.root, 'Anime/Link'))
      failReading((folder) => folder === join(lib.root, 'Anime/Link'), 'EIO')
      expect(await indexer().scan()).toMatchObject({ removed: 0, kept: 1 })
      expect(songs.byId(songId('Link/song.kfn'))).toBeDefined()
    } finally {
      elsewhere.cleanup()
    }
  })

  // ENOENT may be about one of the entries, so it doesn't mean that the folder is gone.
  it.each(['EIO', 'ENOENT'])('keeps songs when reading their folder fails halfway (%s)', async (code) => {
    lib.write('Net/a.kfn', kfnBytes('A'))
    lib.write('Net/b.kfn', kfnBytes('B'))
    await indexer().scan()
    const before = rows()
    let failing = join(lib.root, 'Net')
    failReading((folder) => folder === failing, code)
    expect(await indexer().scan()).toMatchObject({ found: 6, removed: 0, kept: 1, unreadable: ['Net'] })
    expect(rows()).toEqual(before)

    failing = lib.root
    await expect(indexer().scan()).rejects.toThrow(code)
    expect(rows()).toEqual(before)
  })

  it('follows symlinked directories once', async () => {
    symlinkSync(join(lib.root, 'Anime'), join(lib.root, 'AnimeLink'))
    symlinkSync(lib.root, join(lib.root, 'Anime', 'loop'))
    const result = await indexer().scan()
    expect(result.found).toBe(5)
  })

  it('joins a scan that is already running and reports status', async () => {
    const statuses: boolean[] = []
    const ix = indexer({ onStatus: (s) => statuses.push(s.running) })
    const [a, b] = [ix.scan(), ix.scan()]
    expect(a).toBe(b)
    await a
    expect(statuses[0]).toBe(true)
    expect(statuses.at(-1)).toBe(false)
    expect(ix.status).toMatchObject({ running: false, songCount: 5, total: 5, done: 5 })
  })

  it('keeps the index when the library folder is suddenly empty (e.g. an unmounted share)', async () => {
    await indexer().scan()
    for (const f of [
      'Anime/O/ONE PIECE - We Are!.kfn',
      'Anime/P/Pokémon.kfn',
      'Övrigt/Kväll.KFN',
      'Övrigt/broken.kfn',
      'root.kfn',
    ]) {
      lib.remove(f)
    }
    const ix = indexer()
    await expect(ix.scan()).rejects.toThrow(/keeping the existing index/)
    expect(songs.count()).toBe(5)
    expect(songs.search().songs.filter((s) => s.missing)).toEqual([])
    expect(ix.status).toMatchObject({ running: false, songCount: 5 })
    expect(ix.status.lastError).toBe(
      `No .kfn files found in ${lib.root}; keeping the existing index. Is the library mounted?`,
    )
  })

  itAsUser('names the folders when no file can be read, and keeps every song', async () => {
    lib.remove('root.kfn')
    await indexer().scan()
    const known = rows()
    const scanning = withMode(join(lib.root, 'Anime'), 0o000, () => scanWithMode('Övrigt', 0o000))
    await expect(scanning).rejects.toThrow(
      `No .kfn files could be read in ${lib.root}; keeping the existing index. Couldn't read: Anime, Övrigt`,
    )
    expect(rows()).toEqual(known)
    expect(lastScan()).toMatchObject({
      kept: 4,
      unreadable: '["Anime","Övrigt"]',
    })
  })

  itAsUser.each([
    { folders: 5, named: 'F1, F2, F3, F4, F5' },
    { folders: 7, named: 'F1, F2, F3, F4, F5 and 2 more' },
  ])('names at most 5 of $folders unreadable folders', async ({ folders, named }) => {
    const own = tempLibrary()
    const closed = Array.from({ length: folders }, (_, i) => join(own.root, `F${i + 1}`))
    try {
      for (let i = 1; i <= folders; i++) own.write(`F${i}/x.kfn`, kfnBytes(`Song ${i}`))
      const ix = indexer({ root: own.root })
      await ix.scan()
      for (const folder of closed) chmodSync(folder, 0o000)
      await expect(ix.scan()).rejects.toThrow(new RegExp(`Couldn't read: ${named}$`))
    } finally {
      for (const folder of closed) chmodSync(folder, 0o755)
      own.cleanup()
    }
  })

  itAsUser('does not name an unreadable folder that had no songs', async () => {
    await indexer().scan()
    lib.write('lost+found/hidden.kfn', kfnBytes('Hidden'))
    for (const { path } of songs.search().songs) lib.remove(path)
    await expect(scanWithMode('lost+found', 0o000)).rejects.toThrow(/Is the library mounted\?$/)
  })

  it('says how a scan went once, however many wait for it', async () => {
    const finished = vi.fn()
    const ix = indexer({ onFinished: finished })
    const [first, second] = await Promise.all([ix.scan(), ix.scan()])
    expect(second).toBe(first)
    expect(finished).toHaveBeenCalledExactlyOnceWith({ result: first })

    const failed = vi.fn()
    const failing = indexer({ root: join(lib.root, 'nowhere'), onFinished: failed })
    const waiting = [failing.scan(), failing.scan()]
    for (const one of waiting) await expect(one).rejects.toThrow(/ENOENT/)
    expect(failed).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({ code: 'ENOENT' }) })
  })

  it('indexes a brand-new empty library without complaint', async () => {
    const empty = tempLibrary()
    try {
      const result = await indexer({ root: empty.root }).scan()
      expect(result.found).toBe(0)
    } finally {
      empty.cleanup()
    }
  })

  it('records a failed scan', async () => {
    const ix = indexer({ ...later, root: join(lib.root, 'missing') })
    await expect(ix.scan()).rejects.toThrow()
    expect(ix.status.lastError).toMatch(/ENOENT/)
    expect(db.prepare('SELECT * FROM scans').all()).toEqual([
      expect.objectContaining({
        started_by: 'manual',
        finished_at: clock.epochMilliseconds,
        found: 0,
        error: expect.stringMatching(/ENOENT/),
      }),
    ])
  })
})

describe('Indexer, songs whose file is gone', () => {
  /** Every listed song, by path: whether it is marked as missing. */
  const listed = () => Object.fromEntries(songs.search().songs.map((s) => [s.path, s.missing ?? false]))
  it('marks a deleted song, and removes it 7 days after the scan that first missed it', async () => {
    await scan()
    lib.remove(KVALL)
    expect(await scan()).toMatchObject({ found: 4, missing: 1, removed: 0 })
    expect(listed()).toMatchObject({ [KVALL]: true, [POKEMON]: false })
    // Scans in between don't start the time over.
    wait({ hours: 3 * 24 })
    expect(await scan()).toMatchObject({ missing: 0, removed: 0 })
    wait(Temporal.Duration.from({ hours: 4 * 24 }).subtract({ milliseconds: 1 }))
    expect(await scan()).toMatchObject({ missing: 0, removed: 0 })
    expect(listed()[KVALL]).toBe(true)

    wait({ milliseconds: 1 })
    expect(await scan()).toMatchObject({ missing: 0, removed: 1 })
    expect(listed()).not.toHaveProperty([KVALL])
    expect(songs.count()).toBe(4)
  })

  it.each([
    { what: 'as it was', title: 'Kväll', changed: false },
    { what: 'changed', title: 'Kväll, again', changed: true },
  ])('removes the mark when the file is back $what', async ({ title, changed }) => {
    await scan()
    lib.move(KVALL, 'away')
    await scan()
    lib.move('away', KVALL)
    if (changed) lib.write(KVALL, kfnBytes(title, 'Någon'))
    wait({ hours: 8 * 24 })
    expect(await scan()).toMatchObject({ found: 5, added: 0, updated: 0, back: 1, unchanged: 4, removed: 0 })
    expect(listed()[KVALL]).toBe(false)
    expect(songs.byId(songId(KVALL))?.title).toBe(title)
  })

  it('removes a deleted song at once with a period of 0', async () => {
    await scan()
    lib.remove(KVALL)
    expect(await indexer(atOnce).scan()).toMatchObject({ missing: 0, removed: 1 })
    expect(listed()).not.toHaveProperty([KVALL])
  })

  itAsUser('keeps a marked song whose folder cannot be read, even after its time is up', async () => {
    await scan()
    lib.remove(POKEMON)
    await scan()
    wait({ hours: 8 * 24 })
    expect(await scanWithMode('Anime', 0o000, later)).toMatchObject({ removed: 0, missing: 0, kept: 2 })
    expect(listed()).toMatchObject({ [POKEMON]: true, 'Anime/O/ONE PIECE - We Are!.kfn': false })
    expect(await scan()).toMatchObject({ removed: 1, kept: 0 })
  })

  it.each([
    { what: 'a new name', from: KVALL, to: 'Övrigt/Kväll (live).kfn' },
    { what: 'a new folder', from: POKEMON, to: 'Anime/TV/Pokémon.kfn' },
    { what: 'a new name, with a damaged file', from: 'Övrigt/broken.kfn', to: 'Övrigt/still broken.kfn' },
  ])('follows a song to $what', async ({ from, to }) => {
    await scan()
    lib.move(from, to)
    expect(await scan()).toMatchObject({ found: 5, added: 0, moved: 1, missing: 0, removed: 0 })
    expect(listed()).toMatchObject({ [to]: false })
    expect(listed()).not.toHaveProperty([from])
    expect(songs.count()).toBe(5)
  })

  it.each([
    { what: 'a listed song', missingFirst: false },
    { what: 'a missing song', missingFirst: true },
  ])('follows a song renamed onto the file of $what', async ({ missingFirst }) => {
    lib.write('Jul/Snow.kfn', kfnBytes('Snow'))
    lib.write('Jul/Snow v2.kfn', kfnBytes('Snow, remastered'))
    await scan()
    if (missingFirst) {
      lib.remove('Jul/Snow.kfn')
      await scan()
    }
    lib.move('Jul/Snow v2.kfn', 'Jul/Snow.kfn')
    expect(await scan()).toMatchObject({ added: 0, updated: 0, moved: 1, back: 0, missing: 0, removed: 1 })
    expect(listed()).toMatchObject({ 'Jul/Snow.kfn': false })
    expect(listed()).not.toHaveProperty(['Jul/Snow v2.kfn'])
    expect(songs.byId(songId('Jul/Snow.kfn'))?.title).toBe('Snow, remastered')
    expect(songs.count()).toBe(6)
  })

  it('tells what moved, once the new places are in the database', async () => {
    const calls: unknown[] = []
    const onMoved = (moves: ReadonlyMap<string, SongRow>) => {
      expect(db.isTransaction).toBe(false)
      calls.push([...moves].map(([from, row]) => [from, row, songs.byId(row.id)?.path]))
    }
    const options = { onMoved, batchSize: 1 }
    await scan(options)
    lib.write('new.kfn', kfnBytes('New'))
    lib.remove('root.kfn')
    await scan(options)
    expect(calls).toEqual([])

    lib.move(KVALL, 'Jul/Kväll.kfn')
    lib.move(POKEMON, 'Jul/Pokémon.kfn')
    await scan(options)
    // Once for each batch of rows that moved something.
    const told = (from: string, to: string) => [
      [songId(from), expect.objectContaining({ id: songId(to), path: to }), to],
    ]
    expect(calls).toHaveLength(2)
    expect(calls).toEqual(
      expect.arrayContaining([told(KVALL, 'Jul/Kväll.kfn'), told(POKEMON, 'Jul/Pokémon.kfn')]),
    )
  })

  it('keeps the plays of a renamed file', async () => {
    await scan()
    new PlayCounts(db).add(songId(KVALL), '2026-01')
    lib.move(KVALL, 'Jul/Kväll.kfn')
    await scan()
    expect(storedPlays(db)).toEqual([{ song_id: songId('Jul/Kväll.kfn'), month: '2026-01', plays: 1 }])
  })

  it('adds up the plays of a song and of the file that it is renamed onto', async () => {
    await scan()
    const counts = new PlayCounts(db)
    counts.add(songId(KVALL), '2026-01')
    counts.add(songId(POKEMON), '2026-01')
    counts.add(songId(POKEMON), '2025-12')
    lib.move(KVALL, POKEMON)
    await scan()
    expect(storedPlays(db)).toEqual([
      { song_id: songId(POKEMON), month: '2025-12', plays: 1 },
      { song_id: songId(POKEMON), month: '2026-01', plays: 2 },
    ])
  })

  it('keeps the plays of a removed song, for when its file comes back', async () => {
    await scan()
    new PlayCounts(db).add(songId(KVALL), '2026-01')
    lib.remove(KVALL)
    expect(await indexer(atOnce).scan()).toMatchObject({ removed: 1 })
    expect(storedPlays(db)).toEqual([{ song_id: songId(KVALL), month: '2026-01', plays: 1 }])
  })

  it('finds a missing song that turns up in another place at a later scan', async () => {
    await scan()
    lib.move(KVALL, 'away')
    await scan()
    lib.move('away', 'Jul/Kväll.kfn')
    expect(await scan()).toMatchObject({ added: 0, moved: 1, back: 0, missing: 0, removed: 0 })
    expect(listed()).toMatchObject({ 'Jul/Kväll.kfn': false })
    expect(listed()).not.toHaveProperty([KVALL])
  })

  it('follows a song whose date changed with the move', async () => {
    await scan()
    lib.move(KVALL, 'Jul/Kväll.kfn')
    utimesSync(join(lib.root, 'Jul/Kväll.kfn'), new Date(), new Date('2001-02-03T04:05:06Z'))
    expect(await scan()).toMatchObject({ found: 5, added: 0, moved: 1, missing: 0, removed: 0 })
    expect(listed()).not.toHaveProperty([KVALL])
  })

  /** Songs of titles that are equally long have the same size, and here the same time too. */
  const twin = (path: string, title: string) => put(path, kfnBytes(title), NEW)

  it.each([
    {
      what: 'the contents differ, though size and time are the same',
      before: () => twin('Twin/a.kfn', 'Abc'),
      after: () => twin('Twin/c.kfn', 'Xyz'),
    },
    {
      what: 'only the size differs',
      before: () => lib.write('Twin/a.kfn', longKfn('Long')),
      after: () => appendFileSync(lib.write('Twin/c.kfn', longKfn('Long')), 'more'),
    },
  ])('does not take a new file for a moved song when $what', async ({ before, after }) => {
    before()
    await scan()
    lib.remove('Twin/a.kfn')
    after()
    expect(await scan()).toMatchObject({ added: 1, moved: 0, missing: 1, removed: 0 })
    expect(listed()).toMatchObject({ 'Twin/a.kfn': true, 'Twin/c.kfn': false })
  })

  it('follows a folder with identical copies', async () => {
    twin('Twin/a.kfn', 'Abc')
    twin('Twin/b.kfn', 'Abc')
    await scan()
    lib.move('Twin', 'New')
    expect(await scan()).toMatchObject({ found: 7, added: 0, moved: 2, missing: 0, removed: 0 })
    expect(listed()).toMatchObject({ 'New/a.kfn': false, 'New/b.kfn': false })
    expect(songs.count()).toBe(7)
  })

  it('takes one of two new copies for the moved song, and adds the other', async () => {
    await scan()
    lib.move(KVALL, 'Jul/a.kfn')
    lib.write('Jul/b.kfn', readFileSync(join(lib.root, 'Jul/a.kfn')))
    expect(await scan()).toMatchObject({ found: 6, added: 1, moved: 1, missing: 0 })
    expect(listed()).toMatchObject({ 'Jul/a.kfn': false, 'Jul/b.kfn': false })
    expect(songs.count()).toBe(6)
  })

  it.each([
    { what: 'untouched', date: NEW, updated: 0 },
    // Read again, so it is the copy that the scan has just seen.
    { what: 'given a new date', date: new Date(), updated: 1 },
  ])('removes a deleted copy of a song at once, the other one $what', async ({ date, updated }) => {
    twin('Twin/a.kfn', 'Abc')
    twin('Twin/b.kfn', 'Abc')
    await scan()
    lib.remove('Twin/a.kfn')
    lib.touch('Twin/b.kfn', date)
    expect(await scan()).toMatchObject({ updated, moved: 0, missing: 0, removed: 1 })
    expect(listed()).not.toHaveProperty(['Twin/a.kfn'])
    expect(listed()).toMatchObject({ 'Twin/b.kfn': false })
  })

  it('lists only the copy of a song that was marked while the copy could not be seen', async () => {
    await scan()
    lib.write('Jul/Kväll.kfn', readFileSync(join(lib.root, KVALL)))
    expect(await scan()).toMatchObject({ added: 1, moved: 0 })
    lib.remove(KVALL)
    lib.move('Jul/Kväll.kfn', 'away')
    expect(await scan()).toMatchObject({ missing: 2 })
    lib.move('away', 'Jul/Kväll.kfn')
    expect(await scan()).toMatchObject({ added: 0, missing: 0, removed: 1 })
    expect(listed()).not.toHaveProperty([KVALL])
    expect(listed()).toMatchObject({ 'Jul/Kväll.kfn': false })
  })

  it('takes the mark off a returned song before it reads any file', async () => {
    await scan()
    lib.move(KVALL, 'away')
    await scan()
    lib.move('away', KVALL)
    lib.write('Jul/new.kfn', kfnBytes('New'))
    let during: ReturnType<typeof listed> | undefined
    await mockReads((read) => (...args) => {
      during ??= listed()
      return read(...args)
    })
    await scan()
    expect(during).toMatchObject({ [KVALL]: false })
  })

  it('knows a song again however the mount splits its reads', async () => {
    lib.write('Jul/long.kfn', longKfn('Long'))
    await mockReads((read) => (buffer, offset, length, position) => {
      return read(buffer, offset, Math.min(length, 1000), position)
    })
    await scan()
    expect(songs.byId(songId('Jul/long.kfn'))).toMatchObject({ title: 'Long', error: null })
    vi.restoreAllMocks()
    lib.move('Jul/long.kfn', 'Jul/renamed.kfn')
    expect(await scan()).toMatchObject({ added: 0, moved: 1, missing: 0 })
  })

  it('does not take a file that it could only partly read for a moved song', async () => {
    lib.write('Jul/a.kfn', longKfn('Old'))
    lib.write('Jul/b.kfn', longKfn('New, and longer'))
    await scan()
    // Renamed onto the other song, whose entry such a scan leaves as it is.
    lib.move('Jul/b.kfn', 'Jul/a.kfn')
    await mockReads((read) => async (buffer, offset, length, position) => {
      if (position >= 64 * 1024) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return read(buffer, offset, length, position)
    })
    expect(await scan()).toMatchObject({ moved: 0, missing: 1, removed: 0 })
    expect(listed()).toMatchObject({ 'Jul/a.kfn': false, 'Jul/b.kfn': true })
    expect(songs.byId(songId('Jul/a.kfn'))?.title).toBe('Old')

    vi.restoreAllMocks()
    expect(await scan()).toMatchObject({ moved: 1, missing: 0 })
    expect(listed()).not.toHaveProperty(['Jul/b.kfn'])
    expect(songs.byId(songId('Jul/a.kfn'))?.title).toBe('New, and longer')
  })

  itAsUser('follows a song only once the file at its new place can be read', async () => {
    await scan()
    lib.move(KVALL, 'Övrigt/new.kfn')
    expect(await scanWithMode('Övrigt/new.kfn', 0o000, later)).toMatchObject({
      added: 1,
      moved: 0,
      missing: 1,
    })
    expect(listed()).toMatchObject({ [KVALL]: true, 'Övrigt/new.kfn': false })

    // The row at the new place was never read, so it was this song all along: nothing is removed.
    expect(await scan()).toMatchObject({ found: 5, added: 0, updated: 0, moved: 1, removed: 0, unchanged: 4 })
    expect(listed()).not.toHaveProperty([KVALL])
    expect(songs.count()).toBe(5)
  })
})

/** The log of changes to songs. */
const entries = () =>
  db
    .prepare('SELECT kind, path, details FROM song_changes ORDER BY id')
    .all()
    .map(({ kind, path, details }) => ({
      kind: kind as string,
      path: path as string,
      details: details === null ? null : (JSON.parse(details as string) as unknown),
    }))

describe('Indexer, files that were only partly copied', () => {
  const PATH = 'Jul/copy.kfn'
  const music = (start: Uint8Array) => {
    const data = new Uint8Array(300_000)
    data.set(start)
    return data
  }
  const whole = (start = MP3) => kfnBytes('Copy', 'Santa', '', music(start))
  const cut = (start = MP3) => whole(start).subarray(0, 100_000)
  const INCOMPLETE = /^The file is incomplete: 100\.0 kB of 300\.\d kB$/
  const scanned = async () => {
    await indexer().scan()
    return songs.byId(songId(PATH))!
  }
  const log = () => entries().filter((e) => e.path === PATH)

  it('adds a new one with its title and the error, and calls it fixed once it is all there', async () => {
    put(PATH, cut(), OLD)
    expect(await scanned()).toMatchObject({
      title: 'Copy',
      artist: 'Santa',
      error: expect.stringMatching(INCOMPLETE),
    })
    expect(log()).toEqual([
      { kind: 'added', path: PATH, details: { error: [null, expect.stringMatching(INCOMPLETE)] } },
    ])

    put(PATH, whole(), NEW)
    expect(await scanned()).toMatchObject({ title: 'Copy', error: null })
    expect(log().at(-1)).toEqual({
      kind: 'fixed',
      path: PATH,
      details: expect.objectContaining({ error: [expect.stringMatching(INCOMPLETE), null] }),
    })
    expect(log()).toHaveLength(2)
  })

  it('calls a known file that loses its end broken', async () => {
    put(PATH, whole(), OLD)
    expect(await scanned()).toMatchObject({ error: null })
    put(PATH, cut(), NEW)
    expect(await scanned()).toMatchObject({ title: 'Copy', error: expect.stringMatching(INCOMPLETE) })
    expect(log().at(-1)).toEqual({
      kind: 'broken',
      path: PATH,
      details: expect.objectContaining({ error: [null, expect.stringMatching(INCOMPLETE)] }),
    })
  })

  it('keeps both the format of the music and the error', async () => {
    put(PATH, cut(AVI), OLD)
    expect(await scanned()).toMatchObject({ unplayable: 'AVI', error: expect.stringMatching(INCOMPLETE) })
  })

  it('keeps the error when too little is there to tell the format', async () => {
    const key = new TextEncoder().encode('0123456789abcdef')
    const bytes = buildKfn({
      header: { TITL: 'Copy' },
      key,
      entries: [{ name: 'a.mp3', type: KfnEntryType.Music, data: new Uint8Array(64), encrypt: true }],
    })
    // Not a whole number of encrypted blocks, so reading the music fails.
    put(PATH, bytes.subarray(0, -5), OLD)
    expect(await scanned()).toMatchObject({
      title: 'Copy',
      unplayable: null,
      error: expect.stringMatching(/^The file is incomplete: /),
    })
  })

  it.each([
    {
      where: 'list of contents',
      length: (b: Uint8Array) => parseKfnDirectory(b).dataStart - 1,
      title: 'Copy',
    },
    { where: 'header', length: () => 12, title: 'copy' },
  ])('finds one that ends in its $where', async ({ length, title }) => {
    const bytes = kfnBytes('Copy')
    put(PATH, bytes.subarray(0, length(bytes)), OLD)
    expect(await scanned()).toMatchObject({ title, error: CUT_IN_LIST })
  })

  // Both reads of the start of the file are full then.
  it.each([64 * 1024, 1024 * 1024])(
    'finds one of %d bytes that ends in its list of contents',
    async (size) => {
      const name = 'x'.repeat(size)
      const bytes = buildKfn({
        header: { TITL: 'Copy' },
        entries: [{ name, type: KfnEntryType.Image, data: new Uint8Array(4) }],
      })
      put(PATH, bytes.subarray(0, size), OLD)
      expect(await scanned()).toMatchObject({ error: CUT_IN_LIST })
    },
  )

  it('does not call a file incomplete for a list of contents longer than what a scan reads', async () => {
    const bytes = buildKfn({
      header: { TITL: 'Copy' },
      entries: [{ name: 'x'.repeat(1024 * 1024), type: KfnEntryType.Image, data: new Uint8Array(4) }],
    })
    put(PATH, bytes, OLD)
    expect(await scanned()).toMatchObject({ title: 'Copy', error: null })
  })
})

describe('Indexer, the log', () => {
  /** What a scan adds to the log. */
  async function logOf(options?: Partial<IndexerOptions>) {
    const before = entries().length
    await scan(options)
    return entries().slice(before)
  }
  const addedAt = (path: string) => songs.byId(songId(path))?.added_at

  const kvall = (title = 'Kväll') => kfnBytes(title, 'Någon')
  const failReads = (message: string) => mockReads(() => () => Promise.reject(new Error(message)))

  beforeEach(() => {
    put(KVALL, kvall(), OLD)
  })

  it('keeps the record of a scan while the log is cleaned', async () => {
    await scan()
    await scan({
      onStatus: (status) => {
        if (status.running && status.total) cleanLog(db, 'all', true)
      },
    })
    expect(lastScan()).toMatchObject({ id: 2, finished_at: clock.epochMilliseconds, found: 5 })
  })

  it('logs every file of a new library as added, with what is wrong with it', async () => {
    lib.write('Old/avi.kfn', kfnBytes('Old AVI', '', '', AVI))
    const log = await logOf()
    expect(log).toHaveLength(6)
    expect(log).toEqual(
      expect.arrayContaining([
        { kind: 'added', path: KVALL, details: null },
        { kind: 'added', path: POKEMON, details: null },
        { kind: 'added', path: 'Old/avi.kfn', details: { unplayable: [null, 'AVI'] } },
        {
          kind: 'added',
          path: 'Övrigt/broken.kfn',
          details: { error: [null, expect.stringMatching(/KFNB/)] },
        },
      ]),
    )
    expect(db.prepare('SELECT at, title, artist FROM song_changes WHERE path = ?').get(KVALL)).toEqual({
      at: clock.epochMilliseconds,
      title: 'Kväll',
      artist: 'Någon',
    })
    expect(addedAt(KVALL)).toBe(clock.epochMilliseconds)
  })

  it('logs a changed file, with the old and new value of what differs', async () => {
    await scan()
    const added = clock.epochMilliseconds
    wait({ hours: 1 })
    put(KVALL, kvall('Kväll, again'), NEW)
    expect(await logOf()).toEqual([
      {
        kind: 'changed',
        path: KVALL,
        details: {
          title: ['Kväll', 'Kväll, again'],
          size: [kvall().length, kvall('Kväll, again').length],
          mtime_ms: [OLD.getTime(), NEW.getTime()],
        },
      },
    ])
    expect(lastScan()).toMatchObject({ updated: 1 })
    expect(addedAt(KVALL)).toBe(added)
  })

  it('logs a moved file once, and the song keeps when it was added', async () => {
    await scan()
    const added = clock.epochMilliseconds
    wait({ hours: 1 })
    lib.move(KVALL, 'Jul/Kväll.kfn')
    expect(await logOf()).toEqual([
      { kind: 'moved', path: 'Jul/Kväll.kfn', details: { path: [KVALL, 'Jul/Kväll.kfn'] } },
    ])
    expect(addedAt('Jul/Kväll.kfn')).toBe(added)
  })

  it('logs a missing song once when it goes, and once when it is removed', async () => {
    await scan()
    lib.remove(KVALL)
    expect(await logOf()).toEqual([{ kind: 'missing', path: KVALL, details: null }])
    expect(await logOf()).toEqual([])
    wait({ hours: 3 * 24 })
    expect(await logOf()).toEqual([])
    wait({ hours: 4 * 24 })
    expect(await logOf()).toEqual([{ kind: 'removed', path: KVALL, details: null }])
    expect(await logOf()).toEqual([])
    expect(db.prepare("SELECT title, artist FROM song_changes WHERE kind = 'removed'").get()).toEqual({
      title: 'Kväll',
      artist: 'Någon',
    })
  })

  it.each([
    { what: 'as it was', title: null, details: null },
    {
      what: 'changed',
      title: 'Kvall',
      details: {
        title: ['Kväll', 'Kvall'],
        size: expect.anything(),
        mtime_ms: [OLD.getTime(), NEW.getTime()],
      },
    },
  ])('logs a missing song that is back $what', async ({ title, details }) => {
    await scan()
    lib.move(KVALL, 'away')
    await scan()
    lib.move('away', KVALL)
    if (title) put(KVALL, kvall(title), NEW)
    expect(await logOf()).toEqual([{ kind: 'back', path: KVALL, details }])
    expect(lastScan()).toMatchObject({ back: 1, updated: 0 })
  })

  it('logs a damaged file as broken once, and as fixed once', async () => {
    await scan()
    put(KVALL, 'damaged', NEW)
    expect(await logOf()).toEqual([
      {
        kind: 'broken',
        path: KVALL,
        details: expect.objectContaining({ error: [null, expect.stringMatching(/KFNB/)] }),
      },
    ])
    expect(await logOf()).toEqual([])
    expect(await logOf()).toEqual([])
    put(KVALL, kvall(), OLD)
    expect(await logOf()).toEqual([
      {
        kind: 'fixed',
        path: KVALL,
        details: expect.objectContaining({ error: [expect.stringMatching(/KFNB/), null] }),
      },
    ])
    expect(await logOf()).toEqual([])
  })

  it('keeps what it knows of a file that cannot be read, and logs it as broken once', async () => {
    await scan()
    put(KVALL, kvall('Unseen song'), NEW)
    await failReads('EIO')
    expect(await logOf()).toEqual([{ kind: 'broken', path: KVALL, details: { read_error: [null, 'EIO'] } }])
    expect(songs.byId(songId(KVALL))).toMatchObject({ title: 'Kväll', mtime_ms: OLD.getTime(), error: null })
    expect(lastScan()).toMatchObject({ updated: 1 })

    // Another message for the same trouble.
    vi.restoreAllMocks()
    await failReads('ETIMEDOUT')
    expect(await logOf()).toEqual([])
    expect(lastScan()).toMatchObject({ updated: 0 })

    vi.restoreAllMocks()
    expect(await logOf()).toEqual([
      {
        kind: 'fixed',
        path: KVALL,
        details: {
          title: ['Kväll', 'Unseen song'],
          size: expect.anything(),
          mtime_ms: [OLD.getTime(), NEW.getTime()],
          read_error: ['ETIMEDOUT', null],
        },
      },
    ])
  })

  it('logs a new file that cannot be read with its read error, not as damaged', async () => {
    await failReads('EIO')
    expect(await logOf()).toContainEqual({
      kind: 'added',
      path: KVALL,
      details: { read_error: [null, 'EIO'] },
    })
    expect(songs.byId(songId(KVALL))).toMatchObject({ error: null, read_error: 'EIO' })
  })

  it('reads a file that could not be read again, even if it is the old file with its old time', async () => {
    await scan()
    lib.touch(KVALL, NEW)
    await failReads('EIO')
    await scan()
    vi.restoreAllMocks()
    lib.touch(KVALL, OLD)
    expect(await logOf()).toEqual([{ kind: 'fixed', path: KVALL, details: { read_error: ['EIO', null] } }])
    expect(await scan()).toMatchObject({ updated: 0, unchanged: 5 })
  })

  it('logs nothing when an upgrade has every file read again', async () => {
    await scan()
    const log = entries()
    db.exec('UPDATE songs SET mtime_ms = -1')
    expect(await scan()).toMatchObject({ updated: 0, unchanged: 5 })
    expect(entries()).toEqual(log)

    // What did change is logged, without the time that was never known.
    db.exec('UPDATE songs SET mtime_ms = -1')
    put(KVALL, kvall('Kvall'), NEW)
    expect(await logOf()).toEqual([
      { kind: 'changed', path: KVALL, details: { title: ['Kväll', 'Kvall'], size: expect.anything() } },
    ])
  })

  it('gives a missing song and its entry the same time, however long the scan takes', async () => {
    await scan()
    lib.remove(KVALL)
    const ticking = () => (clock = clock.add({ seconds: 1 }))
    await scan({ now: ticking })
    const { at } = db.prepare("SELECT at FROM song_changes WHERE kind = 'missing'").get() as { at: number }
    expect(songs.byId(songId(KVALL))?.missing_since).toBe(at)
  })

  itAsUser('logs nothing about songs in a folder that cannot be read', async () => {
    await scan()
    const log = entries()
    await scanWithMode('Anime', 0o000, later)
    expect(entries()).toEqual(log)
    expect(lastScan()).toMatchObject({ kept: 2, unreadable: '["Anime"]', error: null })
    await scan()
    expect(entries()).toEqual(log)
  })

  it('logs a song whose file another song was moved onto as removed', async () => {
    await scan()
    lib.move(KVALL, POKEMON)
    expect(await logOf()).toEqual([
      { kind: 'removed', path: POKEMON, details: null },
      { kind: 'moved', path: POKEMON, details: expect.objectContaining({ path: [KVALL, POKEMON] }) },
    ])
    expect(lastScan()).toMatchObject({ moved: 1, removed: 1 })
  })

  it('counts in a scan what it logs, with everything happening at once', async () => {
    put('Jul/break.kfn', kfnBytes('Break'), OLD)
    put('Jul/fix.kfn', 'to be fixed', OLD)
    await scan()
    lib.move(KVALL, 'away')
    lib.remove(POKEMON)
    await scan()
    wait({ hours: 8 * 24 })
    lib.move('away', KVALL)
    lib.write('Jul/new.kfn', kfnBytes('New'))
    put('root.kfn', kfnBytes('Root, changed'), NEW)
    lib.move('Anime/O/ONE PIECE - We Are!.kfn', 'Anime/O/We Are!.kfn')
    lib.remove('Övrigt/broken.kfn')
    put('Jul/break.kfn', 'now damaged', NEW)
    put('Jul/fix.kfn', kfnBytes('Fixed'), NEW)

    const kinds = (await logOf({ batchSize: 2 })).map((e) => e.kind)
    expect(kinds.sort()).toEqual([
      'added',
      'back',
      'broken',
      'changed',
      'fixed',
      'missing',
      'moved',
      'removed',
    ])
    expect(lastScan()).toMatchObject({
      ...{ found: 6, added: 1, updated: 3, moved: 1, missing: 1, back: 1, removed: 1, kept: 0 },
      unreadable: '[]',
      error: null,
    })
  })

  it('writes a song and its entry together or neither, and counts only what is written', async () => {
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON song_changes WHEN new.path = 'root.kfn'
             BEGIN SELECT RAISE(ABORT, 'no room'); END`)
    await expect(scan({ batchSize: 1 })).rejects.toThrow('no room')
    expect(songs.byId(songId('root.kfn'))).toBeUndefined()
    expect(entries()).toHaveLength(songs.count())
    expect(lastScan()).toMatchObject({ found: 5, added: songs.count(), error: 'no room' })
  })

  it('records every scan, with when and what started it', async () => {
    const started = clock.epochMilliseconds
    let calls = 0
    // The time moves on while the scan runs.
    const ix = indexer({ now: () => clock.add({ seconds: calls++ }) })
    await Promise.all([ix.scan('startup'), ix.scan('timer')])
    await indexer(later).scan('timer')
    await indexer(later).scan()
    expect(scans().map((s) => s.started_by)).toEqual(['startup', 'timer', 'manual'])
    expect(scans()[0]).toMatchObject({ started_at: started, found: 5, added: 5, error: null })
    expect(scans()[0]!.finished_at).toBeGreaterThan(started)
  })

  it('reports why a scan failed even if that cannot be recorded', async () => {
    db.exec(`CREATE TRIGGER fail BEFORE UPDATE ON scans BEGIN SELECT RAISE(ABORT, 'no room'); END`)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ix = indexer({ root: join(lib.root, 'nowhere') })
    await expect(ix.scan()).rejects.toThrow(/ENOENT/)
    expect(ix.status).toMatchObject({ running: false, lastError: expect.stringMatching(/ENOENT/) })
    expect(logged).toHaveBeenCalled()
  })

  it('deletes scans that did nothing after 90 days, but no others', async () => {
    lib.write('Net/a.kfn', kfnBytes('A'))
    lib.write('Net/b.kfn', kfnBytes('B'))
    const ids = () => scans().map((s) => s.id)
    await scan() // 1: added
    await scan() // 2: nothing
    await expect(scan({ root: join(lib.root, 'nowhere') })).rejects.toThrow() // 3: failed
    failReading((folder) => folder === join(lib.root, 'Net'), 'EIO')
    await scan() // 4: kept
    vi.restoreAllMocks()
    // 5: the server stopped before it was done.
    db.prepare("INSERT INTO scans (started_by, started_at) VALUES ('startup', ?)").run(
      clock.epochMilliseconds,
    )

    wait({ hours: 90 * 24 })
    await scan() // 6: nothing
    expect(ids()).toEqual([1, 2, 3, 4, 5, 6])
    wait({ milliseconds: 1 })
    await scan() // 7: nothing
    expect(ids()).toEqual([1, 3, 4, 5, 6, 7])
    expect(entries()).toHaveLength(7)
  })
})

describe('SongRepository.search', () => {
  beforeEach(async () => {
    await indexer().scan()
  })

  it('matches prefixes, ignores diacritics and case', () => {
    expect(songs.search({ q: 'pokemon' }).songs.map((s) => s.title)).toEqual(['Pokémon Theme'])
    expect(songs.search({ q: 'KVALL' }).total).toBe(1)
    expect(songs.search({ q: 'kita we' }).songs.map((s) => s.title)).toEqual(['We Are!'])
    expect(songs.search({ q: 'nothing-matches-this' }).total).toBe(0)
  })

  it('handles quotes and FTS syntax safely', () => {
    expect(parseSearch('  a "b" ')).toEqual({ match: '"a"* """b"""*', literals: [] })
    expect(parseSearch('   ')).toEqual({ match: null, literals: [] })
    expect(() => songs.search({ q: 'NEAR( " * OR -' })).not.toThrow()
  })

  it('matches symbol-only terms literally', () => {
    lib.write('Musikal/Rock & Roll.kfn', kfnBytes('Rock & Roll', 'Band - Live'))
    lib.write('Musikal/100%.kfn', kfnBytes('100% Pure', 'Some_Artist'))
    return indexer()
      .scan()
      .then(() => {
        expect(parseSearch('rock & -')).toEqual({ match: '"rock"*', literals: ['&', '-'] })
        expect(songs.search({ q: '&' }).songs.map((s) => s.title)).toEqual(['Rock & Roll'])
        expect(songs.search({ q: '-' }).songs.map((s) => s.title)).toEqual(['Rock & Roll'])
        expect(songs.search({ q: 'roll &' }).total).toBe(1)
        expect(songs.search({ q: 'pure &' }).total).toBe(0)
        // LIKE wildcards are literal characters here.
        expect(songs.search({ q: '%' }).songs.map((s) => s.title)).toEqual(['100% Pure'])
        expect(songs.search({ q: '_' }).songs.map((s) => s.artist)).toEqual(['Some_Artist'])
      })
  })

  it('filters by subfolder within a category', async () => {
    lib.write('Anime/Top.kfn', kfnBytes('Top'))
    await indexer().scan()
    expect(songs.search({ category: 'Anime', subcategory: 'O' }).songs.map((s) => s.title)).toEqual([
      'We Are!',
    ])
    expect(songs.search({ category: 'Anime', subcategory: '' }).songs.map((s) => s.title)).toEqual(['Top'])
    expect(songs.search({ category: 'Anime' }).total).toBe(3)
    // Without a category, a subfolder means nothing.
    expect(songs.search({ subcategory: 'O' }).total).toBe(6)
    expect(songs.categories().find((c) => c.category === 'Anime')?.subcategories).toEqual([
      { subcategory: '', count: 1 },
      { subcategory: 'O', count: 1 },
      { subcategory: 'P', count: 1 },
    ])
  })

  it('filters by category and pages results', () => {
    expect(songs.search({ category: 'Anime' }).total).toBe(2)
    // '' is the library root, not "all categories".
    expect(songs.search({ category: '' }).songs.map((s) => s.path)).toEqual(['root.kfn'])
    expect(songs.search({}).total).toBe(5)
    expect(songs.search({ q: 'pokemon', category: 'Övrigt' }).total).toBe(0)
    const page = songs.search({ limit: 2, offset: 2 })
    expect(page).toMatchObject({ total: 5, limit: 2, offset: 2 })
    expect(page.songs).toHaveLength(2)
    expect(songs.search({ limit: 1000 }).limit).toBe(50)
  })

  it('lists by artist then title without a query', () => {
    expect(songs.search().songs.map((s) => s.artist)).toEqual([
      '',
      '',
      'Iwasaki Hiromi',
      'Kitadani Hiroshi',
      'Någon',
    ])
  })
})
