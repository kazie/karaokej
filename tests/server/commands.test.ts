import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChangeKind, FieldChanges } from '../../server/auditLog'
import type { CommandContext } from '../../server/commands'
import { openDb, type Database } from '../../server/db/database'
import { MIGRATIONS } from '../../server/db/migrations'
import { Indexer } from '../../server/indexer'
import { SongRepository } from '../../server/songs'
import { folderOf } from '../../src/shared/folders'
import { kfnBytes, startCommand, tempLibrary, WEEK } from './helpers'

const NOW = Temporal.Instant.from('2026-12-31T12:00:00Z')

let dir: string
let dbPath: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'karaokej-cli-'))
  dbPath = join(dir, 'karaokej.db')
  db = openDb(dbPath)
})

afterEach(() => {
  if (db.isOpen) db.close()
  rmSync(dir, { recursive: true, force: true })
})

const runWith = (context: Partial<CommandContext>, ...args: string[]) =>
  startCommand({ dbPath, now: NOW, timeZone: 'Europe/Stockholm', ...context }, ...args).done

const run = (...args: string[]) => runWith({}, ...args)

/** The lines of a command that worked. */
async function lines(...args: string[]) {
  const { code, stdout, stderr } = await run(...args)
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
  return stdout.split('\n')
}

async function json(...args: string[]) {
  return JSON.parse((await lines(...args, '--json')).join('\n'))
}

const ms = (at: string) => Temporal.Instant.from(at).epochMilliseconds

/** A log entry, as a scan writes it. */
function entry(
  at: string,
  kind: ChangeKind,
  path: string,
  { title = path, details }: { title?: string; details?: FieldChanges } = {},
) {
  db.prepare(
    "INSERT INTO song_changes (at, kind, path, title, artist, details) VALUES (?, ?, ?, ?, '', ?)",
  ).run(ms(at), kind, path, title, details ? JSON.stringify(details) : null)
}

/** The paths of the entries that `log` shows with these options. */
async function logged(...args: string[]): Promise<string[]> {
  const report = await json('log', ...args)
  return report.entries.map((e: { path: string }) => e.path)
}

function insert(table: string, row: Record<string, string | number | null>) {
  const names = Object.keys(row)
  db.prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map(() => '?')})`).run(...Object.values(row))
}

function song(path: string, columns: Record<string, string | number | null> = {}) {
  insert('songs', {
    id: path,
    path,
    category: folderOf(path).category,
    title: path,
    artist: '',
    album: '',
    size: 1,
    mtime_ms: 1,
    indexed_at: 1,
    ...columns,
  })
}

function scanRow(startedBy: string, startedAt: string, columns: Record<string, string | number | null> = {}) {
  insert('scans', { started_by: startedBy, started_at: ms(startedAt), ...columns })
}

const room = (code: string) =>
  db.prepare("INSERT INTO rooms (code, session, last_active_at) VALUES (?, '{}', 0)").run(code)

const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n

describe('log', () => {
  it('shows what scans did to the files, newest first', async () => {
    const lib = tempLibrary()
    try {
      lib.write('Anime/Opening.kfn', kfnBytes('Opening'))
      lib.write('Jul/Snow.kfn', kfnBytes('Snow'))
      lib.write('Jul/Bells.kfn', kfnBytes('Bells'))
      const songs = new SongRepository(db)
      const scanAt = (at: string) =>
        new Indexer({
          db,
          songs,
          root: lib.root,
          missingPeriod: WEEK,
          now: () => Temporal.Instant.from(at),
        }).scan()
      await scanAt('2026-12-28T08:12:00Z')
      lib.write('Jul/Bells.kfn', 'no longer a song')
      await scanAt('2026-12-29T08:12:00Z')
      lib.move('Anime/Opening.kfn', 'Anime/O/Opening.kfn')
      lib.write('Jul/Snow.kfn', kfnBytes('Let It Snow'))
      await scanAt('2026-12-30T20:04:00Z')

      const shown = await lines('log')
      expect(shown.slice(0, 2).sort()).toEqual([
        '2026-12-30 21:04  changed  Jul/Snow.kfn   title: "Snow" → "Let It Snow"',
        '2026-12-30 21:04  moved    Anime/Opening.kfn → Anime/O/Opening.kfn',
      ])
      expect(shown[2]).toBe(
        '2026-12-29 09:12  broken   Jul/Bells.kfn  Not a KFN file (missing KFNB signature)',
      )
      expect(shown.slice(3, 6).map((line) => line.slice(0, 25))).toEqual(
        Array(3).fill('2026-12-28 09:12  added  '),
      )
      expect(shown.slice(6)).toEqual(['', 'Showing 6 of 6.'])
    } finally {
      lib.cleanup()
    }
  })

  it('says what is worth reading about each change', async () => {
    const at = '2026-12-30T10:00:00Z'
    entry(at, 'changed', 'a.kfn', { details: { artist: ['', 'New'], album: ['Old', ''], size: [1, 2] } })
    entry(at, 'changed', 'b.kfn', { details: { size: [1, 2], mtime_ms: [1, 2] } })
    entry(at, 'moved', 'new/c.kfn', {
      details: { path: ['old/c.kfn', 'new/c.kfn'], title: ['C', 'See'], mtime_ms: [1, 2] },
    })
    entry(at, 'moved', 'new/d.kfn', { details: { path: ['d.kfn', 'new/d.kfn'], mtime_ms: [1, 2] } })
    entry(at, 'broken', 'e.kfn', { details: { read_error: [null, 'EACCES: permission denied'] } })
    entry(at, 'changed', 'f.kfn', { details: { size: [1, 2], unplayable: [null, 'AVI'] } })
    entry(at, 'added', 'g.kfn', { details: { error: [null, 'KFN header is too large'] } })
    entry(at, 'fixed', 'h.kfn', { details: { error: ['Not a KFN file', null] } })
    entry(at, 'removed', 'i.kfn')
    // A damaged file may lose its title and artist too: what is wrong with it comes first.
    entry(at, 'broken', 'j.kfn', { details: { artist: ['J', ''], error: [null, 'Not a KFN file'] } })

    const shown = await lines('log')
    expect(shown.slice(0, -2).map((line) => line.slice('2026-12-30 11:00  '.length))).toEqual([
      'broken   j.kfn  Not a KFN file, artist: "J" → ""',
      'removed  i.kfn',
      'fixed    h.kfn',
      'added    g.kfn  KFN header is too large',
      "changed  f.kfn  music browsers can't play: AVI",
      'broken   e.kfn  EACCES: permission denied',
      'moved    d.kfn → new/d.kfn',
      'moved    old/c.kfn → new/c.kfn  title: "C" → "See"',
      'changed  b.kfn  file replaced',
      'changed  a.kfn  artist: "" → "New", album: "Old" → ""',
    ])
  })

  it.each([
    ['2h', '2026-12-31T10:00:00Z', '2026-12-31T09:59:59Z'],
    ['7d', '2026-12-24T12:00:00Z', '2026-12-24T11:59:59Z'],
    ['2w', '2026-12-17T12:00:00Z', '2026-12-17T11:59:59Z'],
    // Calendar months and years, in the time zone: summer time has another offset.
    ['1m', '2026-11-30T12:00:00Z', '2026-11-30T11:59:59Z'],
    ['6m', '2026-06-30T11:00:00Z', '2026-06-30T10:59:59Z'],
    ['1y', '2025-12-31T12:00:00Z', '2025-12-31T11:59:59Z'],
  ])('--since %s shows the entries from that period', async (since, inside, outside) => {
    entry(outside, 'added', 'outside.kfn')
    entry(inside, 'added', 'inside.kfn')
    expect(await logged('--since', since)).toEqual(['inside.kfn'])
    expect((await lines('log', '--since', since)).at(-1)).toBe('Showing 1 of 1.')
  })

  it('--kind shows only those kinds, and can be given more than once', async () => {
    entry('2026-12-01T00:00:00Z', 'existing', 'old.kfn')
    entry('2026-12-02T00:00:00Z', 'added', 'a.kfn')
    entry('2026-12-03T00:00:00Z', 'removed', 'r.kfn')
    entry('2026-12-04T00:00:00Z', 'missing', 'm.kfn')
    expect(await logged('--kind', 'added')).toEqual(['a.kfn'])
    expect(await logged('--kind', 'added', '--kind', 'missing')).toEqual(['m.kfn', 'a.kfn'])
    expect(await logged('--kind', 'existing')).toEqual(['old.kfn'])
    expect((await lines('log', '--kind', 'added')).at(-1)).toBe('Showing 1 of 1.')
  })

  it('leaves out existing songs, and says how many', async () => {
    for (let i = 0; i < 2143; i++) entry('2026-12-01T00:00:00Z', 'existing', `old/${i}.kfn`)
    expect(await lines('log')).toEqual([
      'Showing 0 of 0. Not shown: 2,143 songs that were already there when logging started (--kind existing).',
    ])
    entry('2026-12-02T00:00:00Z', 'added', 'a.kfn')
    expect(await lines('log')).toEqual([
      '2026-12-02 01:00  added    a.kfn',
      '',
      'Showing 1 of 1. Not shown: 2,143 songs that were already there when logging started (--kind existing).',
    ])
    expect(await json('log')).toMatchObject({ total: 1, notShownExisting: 2143 })
    // Only those that the other options would have shown.
    expect(await json('log', '--since', '7d')).toMatchObject({ notShownExisting: 0 })
  })

  it('--folder shows the files in that folder or below, and those that moved out of it', async () => {
    let at = 0
    const add = (path: string, kind: ChangeKind = 'added', details?: FieldChanges) =>
      entry(`2026-12-01T00:00:0${at++}Z`, kind, path, { details })
    add('Anime/x.kfn')
    add('Anime/Ghibli/y.kfn')
    add('Anime 2/z.kfn')
    add('anime/lower.kfn')
    add('Anime.kfn')
    add('Jul/moved.kfn', 'moved', { path: ['Anime/moved.kfn', 'Jul/moved.kfn'] })
    add('Övrigt/å.kfn')

    const anime = ['Jul/moved.kfn', 'Anime/Ghibli/y.kfn', 'Anime/x.kfn']
    expect(await logged('--folder', 'Anime')).toEqual(anime)
    expect(await logged('--folder', 'Anime/')).toEqual(anime)
    // As a shell completes it, or as one may write it.
    expect(await logged('--folder', './Anime')).toEqual(anime)
    expect(await logged('--folder', '/Anime/')).toEqual(anime)
    expect(await logged('--folder', 'Anime//Ghibli')).toEqual(['Anime/Ghibli/y.kfn'])
    expect(await logged('--folder', 'Anime/Ghibli')).toEqual(['Anime/Ghibli/y.kfn'])
    expect(await logged('--folder', 'Övrigt')).toEqual(['Övrigt/å.kfn'])
    expect(await logged('--folder', 'Ani')).toEqual([])
  })

  it('shows 50 entries, or as many as --limit says, and all for 0', async () => {
    for (let i = 0; i < 60; i++) entry('2026-12-01T00:00:00Z', 'added', `${i}.kfn`)
    expect(await logged()).toHaveLength(50)
    expect((await lines('log')).at(-1)).toBe('Showing 50 of 60.')
    expect(await logged('--limit', '2')).toEqual(['59.kfn', '58.kfn'])
    expect((await lines('log', '--limit', '2')).at(-1)).toBe('Showing 2 of 60.')
    expect(await logged('--limit', '0')).toHaveLength(60)
  })
})

describe('log --scans', () => {
  beforeEach(() => {
    scanRow('startup', '2026-12-28T08:00:00Z', {
      finished_at: ms('2026-12-28T08:03:05Z'),
      found: 2143,
      added: 1,
      updated: 2,
      moved: 3,
      missing: 4,
      back: 5,
      removed: 6,
      kept: 7,
      unreadable: '["Anime"]',
    })
    scanRow('timer', '2026-12-29T08:00:00Z', {
      finished_at: ms('2026-12-29T08:00:00.200Z'),
      error: 'No .kfn files found. Is the library mounted?',
    })
    scanRow('manual', '2026-12-30T08:00:00Z')
  })

  it('shows when each ran, for how long, what started it, and what it did', async () => {
    expect(await lines('log', '--scans')).toEqual([
      '2026-12-30 09:00  manual   not finished',
      '2026-12-29 09:00  timer    under 1 s  failed: No .kfn files found. Is the library mounted?',
      '2026-12-28 09:00  startup  3 min 5 s  2,143 files: 1 added, 2 changed, 3 moved, 5 back, ' +
        '4 missing, 6 removed, 7 kept that could not be reached',
      '',
      'Showing 3 of 3.',
    ])
  })

  it('shows what a scan did before it failed, and one that changed nothing', async () => {
    scanRow('manual', '2026-12-31T08:00:00Z', {
      finished_at: ms('2026-12-31T08:00:12Z'),
      found: 10,
      added: 1,
      error: 'disk full',
    })
    scanRow('manual', '2026-12-31T09:00:00Z', { finished_at: ms('2026-12-31T09:00:12Z'), found: 10 })
    expect((await lines('log', '--scans', '--limit', '2')).slice(0, 2)).toEqual([
      '2026-12-31 10:00  manual   12 s       10 files: no changes',
      '2026-12-31 09:00  manual   12 s       10 files: 1 added; failed: disk full',
    ])
  })

  it('takes --since and --limit, and prints JSON', async () => {
    expect((await lines('log', '--scans', '--since', '2d')).at(-1)).toBe('Showing 1 of 1.')
    expect((await lines('log', '--scans', '--limit', '1')).at(-1)).toBe('Showing 1 of 3.')
    const report = await json('log', '--scans')
    expect(report.total).toBe(3)
    expect(report.scans[0]).toMatchObject({
      startedBy: 'manual',
      startedAt: '2026-12-30T08:00:00Z',
      finishedAt: null,
      error: null,
    })
    expect(report.scans[2]).toMatchObject({
      finishedAt: '2026-12-28T08:03:05Z',
      found: 2143,
      added: 1,
      updated: 2,
      moved: 3,
      missing: 4,
      back: 5,
      removed: 6,
      kept: 7,
      unreadable: ['Anime'],
    })
  })

  it.each([
    ['--kind', 'added'],
    ['--folder', 'Anime'],
  ])("can't be combined with %s", async (option, value) => {
    const { code, stdout, stderr } = await run('log', '--scans', option, value)
    expect({ code, stdout }).toEqual({ code: 2, stdout: '' })
    expect(stderr).toContain(`--scans can't be combined with --kind or --folder`)
  })
})

describe('log clean', () => {
  beforeEach(() => {
    entry('2025-01-01T00:00:00Z', 'existing', 'old.kfn')
    entry('2025-06-01T00:00:00Z', 'added', 'older.kfn')
    entry('2026-12-01T00:00:00Z', 'added', 'newer.kfn')
    scanRow('startup', '2025-06-01T00:00:00Z')
    scanRow('timer', '2026-12-01T00:00:00Z')
    song('old.kfn')
  })

  const left = () => ({
    entries: count('song_changes'),
    scans: count('scans'),
    songs: count('songs'),
    rooms: count('rooms'),
  })

  it('counts what it would remove while the server writes, without waiting for it', async () => {
    db.exec('BEGIN IMMEDIATE')
    try {
      expect(await lines('log', 'clean', '--all')).toEqual([expect.stringMatching(/^Would remove [1-9]/)])
    } finally {
      db.exec('ROLLBACK')
    }
  })

  it('only says how many it would remove, without --yes', async () => {
    expect(await lines('log', 'clean', '--before', '1y')).toEqual([
      'Would remove 2 log entries and 1 scan. Add --yes to remove them.',
    ])
    expect(await lines('log', 'clean', '--all')).toEqual([
      'Would remove 3 log entries and 1 scan. Add --yes to remove them.',
    ])
    expect(left()).toEqual({ entries: 3, scans: 2, songs: 1, rooms: 1 })
  })

  it('removes what is older with --yes, and leaves songs and rooms', async () => {
    expect(await lines('log', 'clean', '--before', '1y', '--yes')).toEqual([
      'Removed 2 log entries and 1 scan.',
    ])
    expect(left()).toEqual({ entries: 1, scans: 1, songs: 1, rooms: 1 })
    expect(await logged()).toEqual(['newer.kfn'])
  })

  it('removes all entries and the older scans with --all --yes', async () => {
    expect(await lines('log', 'clean', '--all', '--yes')).toEqual(['Removed 3 log entries and 1 scan.'])
    expect(left()).toEqual({ entries: 0, scans: 1, songs: 1, rooms: 1 })
  })

  it('keeps the newest scan, the newest that finished and the newest that worked', async () => {
    db.exec('DELETE FROM scans')
    const finished = (day: string, columns = {}) =>
      scanRow('timer', `2025-01-${day}T00:00:00Z`, {
        finished_at: ms(`2025-01-${day}T00:00:01Z`),
        ...columns,
      })
    finished('01')
    scanRow('timer', '2025-01-02T00:00:00Z')
    finished('03')
    finished('04', { error: 'No .kfn files found' })
    scanRow('manual', '2025-01-05T00:00:00Z')
    expect(await lines('log', 'clean', '--all')).toEqual([
      'Would remove 3 log entries and 2 scans. Add --yes to remove them.',
    ])
    expect(await lines('log', 'clean', '--all', '--yes')).toEqual(['Removed 3 log entries and 2 scans.'])
    // In the order they were added: the one that worked last, the one that failed and the one that runs.
    expect(db.prepare('SELECT id FROM scans ORDER BY id').all()).toEqual([{ id: 3 }, { id: 4 }, { id: 5 }])
  })

  it('keeps the latest scan although it is older than --before', async () => {
    db.exec('DELETE FROM scans')
    scanRow('timer', '2025-01-01T00:00:00Z', { finished_at: ms('2025-01-01T00:00:01Z') })
    expect(await lines('log', 'clean', '--before', '1y', '--yes')).toEqual([
      'Removed 2 log entries and 0 scans.',
    ])
    expect(count('scans')).toBe(1)
  })

  it('has nothing to remove from an empty log', async () => {
    db.exec('DELETE FROM scans; DELETE FROM song_changes')
    expect(await lines('log', 'clean', '--all')).toEqual([
      'Would remove 0 log entries and 0 scans. Add --yes to remove them.',
    ])
    expect(await lines('log', 'clean', '--all', '--yes')).toEqual(['Removed 0 log entries and 0 scans.'])
  })

  it('does not change what problems says, or the last scan in stats', async () => {
    db.exec('DELETE FROM scans; DELETE FROM songs')
    const lib = tempLibrary()
    try {
      const songs = new SongRepository(db)
      const indexer = new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK })
      lib.write('A/x.kfn', kfnBytes('X'))
      await indexer.scan()
      lib.remove('A/x.kfn')
      await expect(indexer.scan()).rejects.toThrow()
      const said = async () => ({
        problems: await lines('problems'),
        lastScan: (await lines('stats')).find((line) => line.startsWith('Last scan:')),
      })
      const before = await said()
      expect(before.problems[0]).toBe('The last scan failed:')
      await lines('log', 'clean', '--all', '--yes')
      expect(await said()).toEqual(before)
    } finally {
      lib.cleanup()
    }
  })

  it.each([[[]], [['--before', '1y', '--all']], [['--before', 'yesterday']], [['--all', '--json']]])(
    'refuses %j',
    async (options) => {
      const { code, stdout, stderr } = await run('log', 'clean', ...options, '--yes')
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' })
      expect(stderr).not.toBe('')
      expect(left()).toEqual({ entries: 3, scans: 2, songs: 1, rooms: 1 })
    },
  )
})

describe('stats', () => {
  it('counts songs, rooms, the last scan and the changes', async () => {
    song('Anime/a.kfn', { size: 1_500_000_000 })
    song('Anime/b.kfn', { size: 500_000_000 })
    song('Jul/c.kfn', { size: 1_000_000 })
    song('root.kfn', { size: 1_000_000 })
    // Its file is gone, so it takes no room in the library.
    song('Jul/gone.kfn', { size: 7_000_000_000, missing_since: ms('2026-12-30T00:00:00Z') })
    room('ABCD')
    scanRow('startup', '2026-12-20T08:00:00Z', { finished_at: ms('2026-12-20T08:00:01Z'), found: 1 })
    scanRow('timer', '2026-12-30T20:00:00Z', { finished_at: ms('2026-12-30T20:00:12Z'), found: 4, added: 1 })
    entry('2026-11-01T00:00:00Z', 'added', 'long ago.kfn')
    entry('2026-12-10T00:00:00Z', 'removed', 'x.kfn')
    entry('2026-12-30T00:00:00Z', 'added', 'a.kfn')
    entry('2026-12-30T00:00:00Z', 'added', 'b.kfn')
    entry('2026-12-30T00:00:00Z', 'moved', 'c.kfn')
    entry('2026-12-30T00:00:00Z', 'existing', 'd.kfn')

    expect(await lines('stats')).toEqual([
      'Songs: 5 (2.0 GB)',
      '  (no folder)  1',
      '  Anime        2',
      '  Jul          2',
      'Rooms: 2',
      'Last scan: 2026-12-30 21:00, timer, 12 s, 4 files: 1 added',
      'Changes in the last 7 days: 2 added, 1 moved',
      'Changes in the last 30 days: 2 added, 1 moved, 1 removed',
    ])

    const stats = await json('stats')
    expect(stats).toMatchObject({
      songs: 5,
      bytes: 2_002_000_000,
      rooms: 2,
      folders: [
        { folder: '', songs: 1 },
        { folder: 'Anime', songs: 2 },
        { folder: 'Jul', songs: 2 },
      ],
      lastScan: { startedBy: 'timer', startedAt: '2026-12-30T20:00:00Z', added: 1 },
      changes: { last7Days: { added: 2, moved: 1, removed: 0 }, last30Days: { removed: 1 } },
    })
    expect(stats.changes.last7Days).not.toHaveProperty('existing')
  })

  it('counts days as log --since does, also across a clock change', async () => {
    // Stockholm left summer time on 25 October, so these 7 days are an hour longer than 7 times 24 hours.
    const now = Temporal.Instant.from('2026-10-28T12:00:00Z')
    entry('2026-10-21T11:30:00Z', 'added', 'a.kfn')
    const stats = await runWith({ now }, 'stats', '--json')
    expect(JSON.parse(stats.stdout).changes.last7Days.added).toBe(1)
    expect((await runWith({ now }, 'log', '--since', '7d')).stdout).toContain('a.kfn')
  })

  it('lists folders in the order that the app does', async () => {
    for (const folder of ['Övrigt', 'Ärligt', 'Åsa', 'pop']) song(`${folder}/x.kfn`)
    const { folders } = await json('stats')
    expect(folders.map((f: { folder: string }) => f.folder)).toEqual(['pop', 'Åsa', 'Ärligt', 'Övrigt'])
  })

  it('works on an empty database', async () => {
    expect(await lines('stats')).toEqual([
      'Songs: 0 (0 B)',
      // The main room is always there.
      'Rooms: 1',
      'Last scan: none',
      'Changes in the last 7 days: none',
      'Changes in the last 30 days: none',
    ])
    expect(await json('stats')).toMatchObject({ songs: 0, bytes: 0, folders: [], lastScan: null })
  })
})

describe('problems', () => {
  it('lists the songs that need attention, in groups', async () => {
    song('fine.kfn')
    song('damaged.kfn', { error: 'Not a KFN file' })
    song('gone.kfn', {
      missing_since: ms('2026-12-28T12:00:00Z'),
      // What was wrong with the file doesn't matter once it is gone.
      error: 'was damaged',
      read_error: 'was unreadable',
      unplayable: 'WMA',
    })
    song('locked.kfn', { read_error: 'EACCES: permission denied' })
    song('video.kfn', { unplayable: 'AVI' })
    scanRow('timer', '2026-12-29T08:00:00Z', {
      finished_at: ms('2026-12-29T08:00:01Z'),
      unreadable: '["Anime","Jul/x.kfn"]',
    })
    // Still running: it can't say yet.
    scanRow('manual', '2026-12-30T08:00:00Z')

    expect(await lines('problems')).toEqual([
      'Damaged files (1):',
      '  damaged.kfn  Not a KFN file',
      '',
      'Missing (1):',
      '  gone.kfn  since 2026-12-28, a scan removes it from 2027-01-04',
      '',
      "Can't be read just now (1):",
      '  locked.kfn  EACCES: permission denied',
      '',
      "Music that browsers can't play (1):",
      '  video.kfn  AVI',
      '',
      'Not reached by the last scan (2):',
      '  Anime',
      '  Jul/x.kfn',
    ])
    expect(await json('problems')).toEqual({
      damaged: [{ path: 'damaged.kfn', error: 'Not a KFN file' }],
      missing: [{ path: 'gone.kfn', since: '2026-12-28T12:00:00Z', removedFrom: '2027-01-04T12:00:00Z' }],
      unreadable: [{ path: 'locked.kfn', error: 'EACCES: permission denied' }],
      unplayable: [{ path: 'video.kfn', format: 'AVI' }],
      unreached: ['Anime', 'Jul/x.kfn'],
      lastScanError: null,
    })
  })

  it('names a partly copied file after a scan, and not once the copy is complete', async () => {
    const lib = tempLibrary()
    try {
      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      const bytes = kfnBytes('Half')
      lib.write('half.kfn', bytes.subarray(0, -1))
      await scan()
      expect(await lines('problems')).toEqual([
        'Damaged files (1):',
        `  half.kfn  The file is incomplete: ${bytes.length - 1} B of ${bytes.length} B`,
      ])
      lib.write('half.kfn', bytes)
      await scan()
      expect(await lines('problems')).toEqual(['No problems.'])
    } finally {
      lib.cleanup()
    }
  })

  it('says that the last scan failed, and keeps what the last good one could not reach', async () => {
    scanRow('timer', '2026-12-29T08:00:00Z', {
      finished_at: ms('2026-12-29T08:00:01Z'),
      unreadable: '["Anime"]',
    })
    scanRow('timer', '2026-12-30T08:00:00Z', {
      finished_at: ms('2026-12-30T08:00:01Z'),
      error: 'No .kfn files found. Is the library mounted?',
    })
    expect(await lines('problems')).toEqual([
      'The last scan failed:',
      '  No .kfn files found. Is the library mounted?',
      '',
      'Not reached by the last scan (1):',
      '  Anime',
    ])
    expect(await json('problems')).toMatchObject({
      lastScanError: 'No .kfn files found. Is the library mounted?',
      unreached: ['Anime'],
    })
  })

  it('works with a missing period too long for any date', async () => {
    song('gone.kfn', { missing_since: ms('2026-12-28T12:00:00Z') })
    const forever = Temporal.Duration.from({ milliseconds: Number.MAX_SAFE_INTEGER })
    const { code, stdout } = await runWith({ missingPeriod: forever }, 'problems')
    expect({ code, stdout }).toEqual({ code: 0, stdout: 'Missing (1):\n  gone.kfn  since 2026-12-28' })
  })

  it('works on an empty database', async () => {
    expect(await lines('problems')).toEqual(['No problems.'])
    expect(await json('problems')).toEqual({
      damaged: [],
      missing: [],
      unreadable: [],
      unplayable: [],
      unreached: [],
      lastScanError: null,
    })
  })
})

describe('output', () => {
  it('has the same data as JSON, with times in UTC', async () => {
    entry('2026-12-30T20:04:00Z', 'changed', 'a.kfn', {
      title: 'New',
      details: { title: ['Old', 'New'] },
    })
    expect(await json('log')).toEqual({
      entries: [
        {
          at: '2026-12-30T20:04:00Z',
          kind: 'changed',
          path: 'a.kfn',
          title: 'New',
          artist: '',
          details: { title: ['Old', 'New'] },
        },
      ],
      total: 1,
      notShownExisting: 0,
    })
  })

  it.each([
    ['winter', '2026-01-15T12:30:00Z', '2026-01-15 13:30'],
    ['summer', '2026-07-15T12:30:00Z', '2026-07-15 14:30'],
  ])('has Swedish time in %s', async (_, at, shown) => {
    entry(at, 'added', 'a.kfn')
    expect((await lines('log'))[0]).toBe(`${shown}  added    a.kfn`)
    expect((await runWith({ timeZone: 'UTC' }, 'log')).stdout).toContain(`${at.slice(0, 10)} 12:30`)
  })

  it("prints titles and paths without control characters, so they can't change the terminal", async () => {
    const path = 'evil\u009b2J\n.kfn'
    entry('2026-12-30T00:00:00Z', 'changed', path, { details: { title: ['a', '\u001b]0;pwned\u0007'] } })
    song(path, { error: 'bad\r\u007f' })

    for (const args of [['log'], ['problems'], ['log', '--json'], ['problems', '--json']]) {
      const { code, stdout } = await run(...args)
      expect(code).toBe(0)
      expect(stdout).not.toMatch(/[^\P{Cc}\n]/u)
    }
    expect((await lines('log'))[0]).toBe(
      '2026-12-30 01:00  changed  evil\ufffd2J\ufffd.kfn  title: "a" → "\ufffd]0;pwned\ufffd"',
    )
    // JSON only writes them another way.
    expect((await json('log')).entries[0].path).toBe(path)
  })

  it('prints no character that would reorder the line', async () => {
    entry('2026-12-30T00:00:00Z', 'added', 'a\u202Egnp.\u2066kfn')
    expect((await lines('log'))[0]).toBe('2026-12-30 01:00  added    a\ufffdgnp.\ufffdkfn')
    expect((await run('log', '--json')).stdout).not.toMatch(/\p{Bidi_Control}/u)
    expect((await json('log')).entries[0].path).toBe('a\u202Egnp.\u2066kfn')
  })

  it.each([[[]], [['--help']], [['log', '--help']]])('explains the commands for %j', async (args) => {
    const { code, stdout, stderr } = await runWith({ dbPath: join(dir, 'nothing.db') }, ...args)
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
    for (const word of ['log clean', 'stats', 'problems', '--since', '--folder', '--yes', '--json']) {
      expect(stdout).toContain(word)
    }
  })
})

describe('failures', () => {
  it.each([
    [['lgo'], 'Unknown command "lgo"'],
    [['--since', '7d'], 'Missing command'],
    [['--all', '--yes'], 'Missing command'],
    [['log', 'clear'], 'Unknown command "log clear"'],
    [['log', '--sinse', '7d'], "Unknown option '--sinse'"],
    [['stats', '--since', '7d'], 'stats has no option --since'],
    [['log', '--yes'], 'log has no option --yes'],
    [['log', '--since'], '--since'],
    [['log', '--since', '7'], '--since must be a number with'],
    [['log', '--since', '999999999y'], '--since must be a number with'],
    [['log', '--kind', 'deleted'], '--kind must be one of added, changed'],
    [['log', '--limit', 'all'], '--limit must be a whole number'],
    [['log', '--limit', '-1'], '--limit'],
  ])('exits with 2 for %j', async (args, message) => {
    const { code, stdout, stderr } = await run(...args)
    expect({ code, stdout }).toEqual({ code: 2, stdout: '' })
    expect(stderr).toContain(message)
    expect(stderr).toContain('karaokej --help')
    expect(stderr).not.toContain('\ufffd')
  })

  it('fails without a database, and does not create one', async () => {
    const missing = join(dir, 'nothing.db')
    for (const args of [['log'], ['stats'], ['problems'], ['log', 'clean', '--all', '--yes']]) {
      const { code, stdout, stderr } = await runWith({ dbPath: missing }, ...args)
      expect({ code, stdout }).toEqual({ code: 1, stdout: '' })
      expect(stderr).toContain(`No database at ${missing}. Start the server once, or set KARAOKEJ_DB`)
    }
    expect(existsSync(missing)).toBe(false)
  })

  it.each([
    [MIGRATIONS.length - 1, 'is from an older version. Start the new server once'],
    [MIGRATIONS.length + 1, 'is from a newer version. Use the newer karaokej'],
  ])('fails for a database of version %i, and leaves it alone', async (version, message) => {
    db.exec(`PRAGMA user_version = ${version}`)
    for (const args of [['log'], ['log', 'clean', '--all', '--yes']]) {
      const { code, stderr } = await run(...args)
      expect(code).toBe(1)
      expect(stderr).toContain(message)
    }
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: version })
  })

  it('fails for a file that is no database', async () => {
    const file = join(dir, 'notes.txt')
    writeFileSync(file, 'not a database, but long enough to have to be one: '.repeat(20))
    const { code, stderr } = await runWith({ dbPath: file }, 'log')
    expect(code).toBe(1)
    expect(stderr).toContain(`Cannot open database ${file}`)
  })
})

describe('the database', () => {
  it('can be read while the server writes to it', async () => {
    entry('2026-12-01T00:00:00Z', 'added', 'a.kfn')
    db.exec('BEGIN IMMEDIATE')
    entry('2026-12-02T00:00:00Z', 'added', 'b.kfn')
    expect(await logged()).toEqual(['a.kfn'])
    db.exec('COMMIT')
    expect(await logged()).toEqual(['b.kfn', 'a.kfn'])
  })

  it('can be read when no server is running', async () => {
    entry('2026-12-01T00:00:00Z', 'added', 'a.kfn')
    db.close()
    expect(await logged()).toEqual(['a.kfn'])
  })

  it('is not changed by log, stats or problems', async () => {
    entry('2026-12-01T00:00:00Z', 'added', 'a.kfn')
    // As a server that was killed leaves it: with writes that are only in the WAL file.
    const left = join(dir, 'left.db')
    copyFileSync(dbPath, left)
    copyFileSync(`${dbPath}-wal`, `${left}-wal`)
    const before = readFileSync(left)
    for (const command of ['log', 'stats', 'problems']) {
      expect(await runWith({ dbPath: left }, command)).toMatchObject({ code: 0 })
    }
    expect((await runWith({ dbPath: left }, 'log')).stdout).toContain('a.kfn')
    // A connection that could write would have moved the WAL file into the database as it closed.
    expect(readFileSync(left)).toEqual(before)
  })
})
