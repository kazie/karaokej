import { chmodSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { migrate, openDb, schemaVersion } from '../../server/db/database'
import { MIGRATIONS } from '../../server/db/migrations'
import { Indexer, songId } from '../../server/indexer'
import { RoomStore } from '../../server/roomStore'
import { SongRepository } from '../../server/songs'
import { AVI, kfnBytes, tempLibrary, WEEK, isRoot } from './helpers'

/** A row as a scan wrote it before migration 6, with the size and time of the file at `file`. */
function insertIndexed(db: DatabaseSync, path: string, file: string) {
  const { size, mtimeMs } = statSync(file)
  db.prepare(
    `INSERT INTO songs (id, path, category, title, artist, album, size, mtime_ms, indexed_at)
     VALUES (?, ?, '', ?, '', '', ?, ?, 1)`,
  ).run(songId(path), path, path, size, Math.trunc(mtimeMs))
}

describe('migrations', () => {
  it('migrates an empty database to the latest version', () => {
    const db = openDb(':memory:')
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'songs_fts'").get()).toBeTruthy()
  })

  it('backfills the subfolder of songs indexed before migration 3', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 2))
    const insert = db.prepare(
      `INSERT INTO songs (id, path, category, title, artist, album, size, mtime_ms, indexed_at)
       VALUES (?, ?, '', '', '', '', 1, 1, 1)`,
    )
    const paths = ['root.kfn', 'Anime/x.kfn', 'Anime/Ghibli/x.kfn', 'Anime/Ghibli/Movies/x.kfn']
    paths.forEach((path, i) => insert.run(`s${i}`, path))
    migrate(db)
    const rows = db.prepare('SELECT id, subcategory FROM songs ORDER BY id').all()
    expect(rows.map((r) => r.subcategory)).toEqual(['', '', 'Ghibli', 'Ghibli'])
  })

  it('moves the settings from before rooms to the main room', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 3))
    const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    insert.run('autoSkipInterludes', 'true')
    insert.run('outline', '"thick"')
    insert.run('highlight', 'not json')
    migrate(db)
    expect(new RoomStore(db).all()).toMatchObject([
      {
        code: 'main',
        session: { queue: [], settings: { autoSkipInterludes: true, outline: 'thick', highlight: 'wipe' } },
      },
    ])
  })

  it('has the next scan find unplayable music in songs indexed before migration 5', async () => {
    const lib = tempLibrary()
    try {
      const file = lib.write('old.kfn', kfnBytes('Old', '', '', AVI))
      const db = new DatabaseSync(':memory:')
      migrate(db, MIGRATIONS.slice(0, 4))
      insertIndexed(db, 'old.kfn', file)
      migrate(db)
      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      expect(await scan()).toMatchObject({ added: 0, updated: 1 })
      expect(songs.byId(songId('old.kfn'))).toMatchObject({ title: 'Old', unplayable: 'AVI' })
      expect(await scan()).toMatchObject({ updated: 0, unchanged: 1 })
    } finally {
      lib.cleanup()
    }
  })

  it('has the next scan read songs from before migration 6, so that renames are recognised', async () => {
    const lib = tempLibrary()
    try {
      const db = new DatabaseSync(':memory:')
      migrate(db, MIGRATIONS.slice(0, 5))
      insertIndexed(db, 'old.kfn', lib.write('old.kfn', kfnBytes('Old')))
      // Renamed before the first scan after the upgrade: there is nothing to know it by.
      lib.write('after.kfn', kfnBytes('Renamed'))
      insertIndexed(db, 'before.kfn', join(lib.root, 'after.kfn'))
      migrate(db)
      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      expect(await scan()).toMatchObject({ added: 1, updated: 1, moved: 0, missing: 1 })
      lib.move('old.kfn', 'new.kfn')
      expect(await scan()).toMatchObject({ added: 0, moved: 1, missing: 0 })
    } finally {
      lib.cleanup()
    }
  })

  it('logs each song from before the log once, and the next scan adds nothing', async () => {
    const lib = tempLibrary()
    try {
      const db = new DatabaseSync(':memory:')
      migrate(db, MIGRATIONS.slice(0, 5))
      // Their titles are what the files say, as a scan would have written them.
      for (const path of ['b.kfn', 'a.kfn']) insertIndexed(db, path, lib.write(path, kfnBytes(path)))
      const before = Date.now()
      migrate(db)
      const entries = () =>
        db.prepare('SELECT kind, path, title, details FROM song_changes ORDER BY id').all()
      const existing = [
        { kind: 'existing', path: 'a.kfn', title: 'a.kfn', details: null },
        { kind: 'existing', path: 'b.kfn', title: 'b.kfn', details: null },
      ]
      expect(entries()).toEqual(existing)
      const { at } = db.prepare('SELECT min(at) AS at FROM song_changes').get() as { at: number }
      // SQLite's clock may be a moment apart from this one.
      expect(Math.abs(at - before)).toBeLessThan(1000)

      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      expect(await scan()).toMatchObject({ added: 0, updated: 0, unchanged: 2 })
      expect(entries()).toEqual(existing)
      expect(songs.byId(songId('a.kfn'))).toMatchObject({ added_at: null })
    } finally {
      lib.cleanup()
    }
  })

  it('adds nothing to the log for a file that was damaged before the upgrade', async () => {
    const lib = tempLibrary()
    try {
      const db = new DatabaseSync(':memory:')
      migrate(db, MIGRATIONS.slice(0, 5))
      insertIndexed(db, 'bad.kfn', lib.write('bad.kfn', 'not a song'))
      db.exec("UPDATE songs SET title = 'bad', error = 'Not a KFN file (missing KFNB signature)'")
      migrate(db)
      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      expect(await scan()).toMatchObject({ updated: 0, unchanged: 1 })
      expect(db.prepare('SELECT kind FROM song_changes').all()).toEqual([{ kind: 'existing' }])
    } finally {
      lib.cleanup()
    }
  })

  it.skipIf(isRoot)(
    'adds nothing to the log for a file that could not be read before the upgrade, and still cannot',
    async () => {
      const lib = tempLibrary()
      try {
        const db = new DatabaseSync(':memory:')
        migrate(db, MIGRATIONS.slice(0, 6))
        // As a scan wrote a new file that it could not read: in `error`, and without a fingerprint.
        const file = lib.write('locked.kfn', kfnBytes('Locked'))
        insertIndexed(db, 'locked.kfn', file)
        db.exec("UPDATE songs SET title = 'locked', error = 'EACCES: permission denied, open'")
        chmodSync(file, 0o000)
        migrate(db)
        const songs = new SongRepository(db)
        const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
        expect(await scan()).toMatchObject({ updated: 0, unchanged: 1 })
        expect(db.prepare('SELECT kind FROM song_changes').all()).toEqual([{ kind: 'existing' }])
        expect(songs.byId(songId('locked.kfn'))).toMatchObject({ title: 'locked', error: null })

        chmodSync(file, 0o644)
        expect(await scan()).toMatchObject({ updated: 1 })
        expect(db.prepare('SELECT kind FROM song_changes ORDER BY id DESC').get()).toEqual({ kind: 'fixed' })
      } finally {
        lib.cleanup()
      }
    },
  )

  it('has the next scan read every song from before migration 9, and logs only the incomplete ones', async () => {
    const lib = tempLibrary()
    try {
      const db = new DatabaseSync(':memory:')
      migrate(db, MIGRATIONS.slice(0, 8))
      const bytes = kfnBytes('cut.kfn')
      insertIndexed(db, 'cut.kfn', lib.write('cut.kfn', bytes.subarray(0, -1)))
      insertIndexed(db, 'whole.kfn', lib.write('whole.kfn', kfnBytes('whole.kfn')))
      migrate(db)
      const songs = new SongRepository(db)
      const scan = () => new Indexer({ db, songs, root: lib.root, missingPeriod: WEEK }).scan()
      expect(await scan()).toMatchObject({ added: 0, updated: 1, unchanged: 1 })
      expect(db.prepare('SELECT kind, path FROM song_changes').all()).toEqual([
        { kind: 'broken', path: 'cut.kfn' },
      ])
      expect(await scan()).toMatchObject({ updated: 0, unchanged: 2 })
    } finally {
      lib.cleanup()
    }
  })

  it('applies only pending migrations', () => {
    const db = new DatabaseSync(':memory:')
    const steps = ['CREATE TABLE a (x)', 'CREATE TABLE b (x)']
    expect(migrate(db, steps.slice(0, 1))).toBe(1)
    expect(migrate(db, steps)).toBe(2)
    expect(migrate(db, steps)).toBe(2)
    expect(schemaVersion(db)).toBe(2)
  })

  it('rolls back a failing migration', () => {
    const db = new DatabaseSync(':memory:')
    expect(() =>
      migrate(db, ['CREATE TABLE a (x)', 'CREATE TABLE b (x); SELECT nope FROM nothing']),
    ).toThrow()
    expect(schemaVersion(db)).toBe(1)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA user_version = 99')
    expect(() => migrate(db)).toThrow(/newer/)
  })
})
