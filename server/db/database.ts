import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { errorMessage } from '../../src/shared/errors'
import { MIGRATIONS } from './migrations'

export type Database = DatabaseSync

export function transaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function schemaVersion(db: Database): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
}

/** Apply pending migrations, each in its own transaction. Returns the new schema version. */
export function migrate(db: Database, migrations: readonly string[] = MIGRATIONS): number {
  const current = schemaVersion(db)
  if (current > migrations.length) {
    throw new Error(`Database schema version ${current} is newer than this app (${migrations.length})`)
  }
  for (let version = current; version < migrations.length; version++) {
    transaction(db, () => {
      db.exec(migrations[version]!)
      db.exec(`PRAGMA user_version = ${version + 1}`)
    })
  }
  return migrations.length
}

/** Open (creating if needed) and migrate the database. Use `:memory:` in tests. */
export function openDb(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  let db: DatabaseSync
  try {
    db = new DatabaseSync(path)
  } catch (e) {
    throw new Error(`Cannot open database ${path} (is its directory writable?)`, { cause: e })
  }
  // NORMAL: rooms are saved on every change, and syncing each write to disk would hold up all of them.
  // A power cut can lose the last few changes, but can't damage the database.
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON',
  )
  migrate(db)
  return db
}

/** Open the database that the server made, without creating or migrating it. */
export function openExistingDb(path: string, { write }: { write: boolean }): Database {
  if (!statSync(path, { throwIfNoEntry: false })) {
    throw new Error(`No database at ${path}. Start the server once, or set KARAOKEJ_DB to where it is.`)
  }
  let db: DatabaseSync | undefined
  let version: number
  try {
    db = new DatabaseSync(path, { readOnly: !write, timeout: 5000 })
    version = schemaVersion(db)
  } catch (e) {
    db?.close()
    throw new Error(`Cannot open database ${path}: ${errorMessage(e)}`, { cause: e })
  }
  if (version === MIGRATIONS.length) return db
  db.close()
  throw new Error(
    version < MIGRATIONS.length
      ? `Database ${path} is from an older version. Start the new server once, which upgrades it.`
      : `Database ${path} is from a newer version. Use the newer karaokej.`,
  )
}
