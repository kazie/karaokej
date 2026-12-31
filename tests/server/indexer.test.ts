import { chmodSync, Dir, symlinkSync, type Dirent, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type Database } from '../../server/db/database'
import { Indexer, songId } from '../../server/indexer'
import { parseSearch, SongRepository } from '../../server/songs'
import { buildKfn } from '../../src/kfn/buildKfn'
import { KfnEntryType } from '../../src/kfn/parseKfn'
import { AVI, kfnBytes, MP3, tempLibrary } from './helpers'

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

const indexer = () => new Indexer({ db, songs, root: lib.root, concurrency: 2 })
const rows = () => db.prepare('SELECT * FROM songs ORDER BY path').all()

/** Scan while a folder has other permissions. */
async function scanWithMode(folder: string, mode: number) {
  const abs = join(lib.root, folder)
  chmodSync(abs, mode)
  try {
    return await indexer().scan()
  } finally {
    chmodSync(abs, 0o755)
  }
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

// Root ignores permissions.
const itAsUser = it.skipIf(process.getuid?.() === 0)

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

    const result = await indexer().scan()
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
    const result = await new Indexer({ db, songs, root: lib.root, concurrency: 6, batchSize: 3 }).scan()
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
      removed: 0,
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
    expect(await scanWithMode('Anime', 0o000)).toMatchObject({ removed: 3, kept: 2, unreadable: ['Anime'] })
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
    const ix = new Indexer({ db, songs, root: lib.root, onStatus: (s) => statuses.push(s.running) })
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
    expect(ix.status).toMatchObject({ running: false, songCount: 5 })
    expect(ix.status.lastError).toMatch(/Is the library mounted/)
  })

  it('indexes a brand-new empty library without complaint', async () => {
    const empty = tempLibrary()
    try {
      const result = await new Indexer({ db, songs, root: empty.root }).scan()
      expect(result.found).toBe(0)
    } finally {
      empty.cleanup()
    }
  })

  it('records a failed scan', async () => {
    const ix = new Indexer({ db, songs, root: join(lib.root, 'missing') })
    await expect(ix.scan()).rejects.toThrow()
    expect(ix.status.lastError).toMatch(/ENOENT/)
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
