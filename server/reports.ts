/**
 * What `karaokej` shows about the library, as plain data: both its text and its JSON are made from this.
 * Times are `Temporal.Instant`, which `JSON.stringify` writes in UTC.
 */

import {
  CHANGE_KINDS,
  type ChangeKind,
  type FieldChanges,
  type ScanChange,
  type ScanStarter,
} from './auditLog'
import type { Database } from './db/database'
import type { ScanResult } from './indexer'
import { SongRepository } from './songs'

const instant = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms)

/** SQLite's `LIMIT -1` is no limit. */
const sqlLimit = (limit: number) => (limit === 0 ? -1 : limit)

const SCAN_KINDS = CHANGE_KINDS.filter((kind): kind is ScanChange => kind !== 'existing')

export interface LogEntry {
  at: Temporal.Instant
  kind: ChangeKind
  path: string
  title: string
  artist: string
  details: FieldChanges | null
}

export interface LogFilter {
  since?: Temporal.Instant
  /** Empty for all but `existing`. */
  kinds: readonly ChangeKind[]
  folder?: string
  /** 0 for all. */
  limit: number
}

export interface LogReport {
  /** Newest first. */
  entries: LogEntry[]
  /** How many match, whatever the limit. */
  total: number
  /** Matching `existing` entries that were left out because no kind was asked for. */
  notShownExisting: number
}

// Whole folder names, and not `LIKE`, which ignores case. A move is also in the folder that it left.
const LOG_MATCH = `
  FROM song_changes
  WHERE at >= :since
    AND kind IN (SELECT value FROM json_each(:kinds))
    AND (substr(path, 1, length(:folder)) = :folder
      OR substr(json_extract(details, '$.path[0]'), 1, length(:folder)) = :folder)`

export function logReport(db: Database, { since, kinds, folder, limit }: LogFilter): LogReport {
  const match = (matching: readonly ChangeKind[]) => ({
    since: since?.epochMilliseconds ?? Number.MIN_SAFE_INTEGER,
    kinds: JSON.stringify(matching),
    folder: folder ? `${folder}/` : '',
  })
  const count = (matching: readonly ChangeKind[]) =>
    (db.prepare(`SELECT count(*) AS n ${LOG_MATCH}`).get(match(matching)) as { n: number }).n
  const shown = kinds.length ? kinds : SCAN_KINDS
  const rows = db
    .prepare(
      `SELECT at, kind, path, title, artist, details ${LOG_MATCH} ORDER BY at DESC, id DESC LIMIT :limit`,
    )
    .all({ ...match(shown), limit: sqlLimit(limit) }) as unknown as (Omit<LogEntry, 'at' | 'details'> & {
    at: number
    details: string | null
  })[]
  return {
    entries: rows.map((row) => ({
      ...row,
      at: instant(row.at),
      details: row.details === null ? null : (JSON.parse(row.details) as FieldChanges),
    })),
    total: count(shown),
    notShownExisting: kinds.length ? 0 : count(['existing']),
  }
}

export interface ScanEntry extends Omit<ScanResult, 'unchanged'> {
  startedBy: ScanStarter
  startedAt: Temporal.Instant
  /** Null while it runs, and for good if the server stopped before it was done. */
  finishedAt: Temporal.Instant | null
  error: string | null
}

export interface ScanFilter {
  since?: Temporal.Instant
  /** 0 for all. */
  limit: number
}

export interface ScanReport {
  /** Newest first. */
  scans: ScanEntry[]
  total: number
}

type ScanRow = Omit<ScanEntry, 'startedBy' | 'startedAt' | 'finishedAt' | 'unreadable'> & {
  started_by: ScanStarter
  started_at: number
  finished_at: number | null
  unreadable: string
}

export function scanReport(db: Database, { since, limit }: ScanFilter): ScanReport {
  const from = since?.epochMilliseconds ?? Number.MIN_SAFE_INTEGER
  const { n } = db.prepare('SELECT count(*) AS n FROM scans WHERE started_at >= ?').get(from) as { n: number }
  const rows = db
    .prepare(
      `SELECT started_by, started_at, finished_at, found, added, updated, moved, missing, back, removed, kept,
         unreadable, error
       FROM scans WHERE started_at >= ? ORDER BY started_at DESC, id DESC LIMIT ?`,
    )
    .all(from, sqlLimit(limit)) as unknown as ScanRow[]
  const scans = rows.map(({ started_by, started_at, finished_at, unreadable, ...counts }) => ({
    startedBy: started_by,
    startedAt: instant(started_at),
    finishedAt: finished_at === null ? null : instant(finished_at),
    ...counts,
    unreadable: JSON.parse(unreadable) as string[],
  }))
  return { scans, total: n }
}

export interface CleanCounts {
  entries: number
  scans: number
}

const FINISHED = 'WHERE finished_at IS NOT NULL'
const WORKED = `${FINISHED} AND error IS NULL`

/** The newest scan of those that match. `problems` reads with this, and cleaning keeps what it finds. */
const newestScan = (column: string, which = '') =>
  `SELECT ${column} FROM scans ${which} ORDER BY started_at DESC, id DESC LIMIT 1`

/**
 * The scans that cleaning keeps: the newest, which is also a running one; the newest that finished, as
 * `problems` says whether it failed; and the newest that worked, as `problems` shows what it couldn't reach.
 */
const LATEST_SCANS = ['', FINISHED, WORKED]
  // SQLite only takes an order and a limit in a part of a union when it is a query of its own.
  .map((which) => `SELECT * FROM (${newestScan('id', which)})`)
  .join(' UNION ')

/**
 * How many log entries and scans are older than `before`, the latest scans aside; with `remove`, they are
 * removed.
 */
export function cleanLog(db: Database, before: Temporal.Instant | 'all', remove: boolean): CleanCounts {
  const cutoff = before === 'all' ? Number.MAX_SAFE_INTEGER : before.epochMilliseconds
  const older = (table: string, time: string, andAlso = '') => {
    const where = `FROM ${table} WHERE ${time} < ? ${andAlso}`
    if (remove) return Number(db.prepare(`DELETE ${where}`).run(cutoff).changes)
    return (db.prepare(`SELECT count(*) AS n ${where}`).get(cutoff) as { n: number }).n
  }
  return {
    entries: older('song_changes', 'at'),
    scans: older('scans', 'started_at', `AND id NOT IN (${LATEST_SCANS})`),
  }
}

export type KindCounts = Record<ScanChange, number>

export interface StatsReport {
  /** Missing songs are still in the list, so they count. */
  songs: number
  /** Per top folder; `''` for the songs that are in none. */
  folders: { folder: string; songs: number }[]
  /** Of the files that are there. */
  bytes: number
  rooms: number
  lastScan: ScanEntry | null
  changes: { last7Days: KindCounts; last30Days: KindCounts }
}

function changesSince(db: Database, since: Temporal.Instant): KindCounts {
  const counts = Object.fromEntries(SCAN_KINDS.map((kind) => [kind, 0])) as KindCounts
  const rows = db
    .prepare(
      `SELECT kind, count(*) AS n FROM song_changes WHERE at >= ? AND kind != 'existing' GROUP BY kind`,
    )
    .all(since.epochMilliseconds) as { kind: ScanChange; n: number }[]
  for (const { kind, n } of rows) counts[kind] = n
  return counts
}

export function statsReport(db: Database, now: Temporal.ZonedDateTime): StatsReport {
  const totals = db
    .prepare(
      `SELECT count(*) AS songs, coalesce(sum(size) FILTER (WHERE missing_since IS NULL), 0) AS bytes,
         (SELECT count(*) FROM rooms) AS rooms
       FROM songs`,
    )
    .get() as { songs: number; bytes: number; rooms: number }
  const folders = new SongRepository(db)
    .categories()
    .map(({ category, count }) => ({ folder: category, songs: count }))
  const daysAgo = (days: number) => now.subtract({ days }).toInstant()
  return {
    songs: totals.songs,
    folders,
    bytes: totals.bytes,
    rooms: totals.rooms,
    lastScan: scanReport(db, { limit: 1 }).scans[0] ?? null,
    changes: { last7Days: changesSince(db, daysAgo(7)), last30Days: changesSince(db, daysAgo(30)) },
  }
}

export interface ProblemsReport {
  damaged: { path: string; error: string }[]
  /** `removedFrom`: from when a scan removes the song; null if that is further off than any date. */
  missing: { path: string; since: Temporal.Instant; removedFrom: Temporal.Instant | null }[]
  unreadable: { path: string; error: string }[]
  unplayable: { path: string; format: string }[]
  /** Why the last finished scan failed, if it did. */
  lastScanError: string | null
  /** What the last scan that worked couldn't reach. */
  unreached: string[]
}

/** The latest time that a `Temporal.Instant` can hold, as epoch milliseconds. */
const LAST_INSTANT = 8.64e15

export function problemsReport(db: Database, missingPeriod: Temporal.Duration): ProblemsReport {
  // A song whose file is gone is only missing: what was wrong with the file no longer matters.
  const withColumn = <T>(column: 'error' | 'read_error' | 'unplayable', as: string) =>
    db
      .prepare(
        `SELECT path, ${column} AS ${as} FROM songs
         WHERE ${column} IS NOT NULL AND missing_since IS NULL ORDER BY path`,
      )
      .all() as T[]
  const missing = db
    .prepare('SELECT path, missing_since FROM songs WHERE missing_since IS NOT NULL ORDER BY path')
    .all() as { path: string; missing_since: number }[]
  const last = db.prepare(newestScan('error', FINISHED)).get() as { error: string | null } | undefined
  // A scan that failed may not have got far enough to say what it can't reach.
  const reached = db.prepare(newestScan('unreadable', WORKED)).get() as { unreadable: string } | undefined
  const period = missingPeriod.total('milliseconds')
  return {
    damaged: withColumn('error', 'error'),
    missing: missing.map(({ path, missing_since }) => ({
      path,
      since: instant(missing_since),
      removedFrom: missing_since + period > LAST_INSTANT ? null : instant(missing_since + period),
    })),
    unreadable: withColumn('read_error', 'error'),
    unplayable: withColumn('unplayable', 'format'),
    lastScanError: last?.error ?? null,
    unreached: reached ? (JSON.parse(reached.unreadable) as string[]) : [],
  }
}
