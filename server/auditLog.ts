/** The history of the library: every scan, and every song file that a scan added, changed or took away. */

import type { Database } from './db/database'
import type { ScanResult } from './indexer'
import type { SongRow } from './songs'

export type ScanStarter = 'startup' | 'timer' | 'manual'
export const CHANGE_KINDS = [
  'added',
  'changed',
  'moved',
  'missing',
  'back',
  'removed',
  'broken',
  'fixed',
  'existing',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]
/** What a scan can find. Only the migration that started the log writes `existing`. */
export type ScanChange = Exclude<ChangeKind, 'existing'>

const LOGGED_FIELDS = [
  'path',
  'title',
  'artist',
  'album',
  'size',
  'mtime_ms',
  'error',
  'read_error',
  'unplayable',
] as const satisfies readonly (keyof SongRow)[]

export type LoggedField = (typeof LOGGED_FIELDS)[number]
export type FieldChanges = {
  [F in LoggedField]?: [from: SongRow[F] | null, to: SongRow[F] | null]
}

/** The count of a scan that each kind of entry is in. */
export const COUNTED_AS = {
  added: 'added',
  changed: 'updated',
  broken: 'updated',
  fixed: 'updated',
  moved: 'moved',
  missing: 'missing',
  back: 'back',
  removed: 'removed',
} as const satisfies Record<ScanChange, keyof ScanResult>

/** A scan that did nothing is only of interest for a while. */
const QUIET_SCANS_KEPT = Temporal.Duration.from({ hours: 90 * 24 })

const NO_TROUBLE = { error: null, read_error: null, unplayable: null }

const isBroken = (song: SongRow) => song.error !== null || song.read_error !== null

function differs(field: LoggedField, before: SongRow, after: SongRow): boolean {
  // A migration sets this to have the file read again: the old time is unknown.
  if (field === 'mtime_ms' && before.mtime_ms === -1) return false
  // Only whether the file can be read counts, not what the trouble is this time.
  if (field === 'read_error') return (before.read_error === null) !== (after.read_error === null)
  return before[field] !== after[field]
}

function fieldChanges(before: SongRow, after: SongRow): FieldChanges | null {
  const changed = LOGGED_FIELDS.filter((f) => differs(f, before, after))
  return changed.length ? Object.fromEntries(changed.map((f) => [f, [before[f], after[f]]])) : null
}

/** The entry for a song that was `before` and is `after`, null where there is no song; or no entry. */
export function changeBetween(
  before: SongRow | null,
  after: SongRow | null,
): { kind: ScanChange; details: FieldChanges | null } | null {
  if (!before) {
    // Of a new file, only what is wrong with it.
    return after && { kind: 'added', details: fieldChanges({ ...after, ...NO_TROUBLE }, after) }
  }
  if (!after) return { kind: 'removed', details: null }
  if (before.missing_since === null && after.missing_since !== null) return { kind: 'missing', details: null }
  const details = fieldChanges(before, after)
  const returned = before.missing_since !== null && after.missing_since === null
  if (!details && !returned) return null
  let kind: ScanChange = 'changed'
  if (before.path !== after.path) kind = 'moved'
  else if (returned) kind = 'back'
  else if (isBroken(before) !== isBroken(after)) kind = isBroken(after) ? 'broken' : 'fixed'
  return { kind, details }
}

/** Writes the tables `scans` and `song_changes`. */
export class AuditLog {
  private readonly changeStmt
  private readonly startStmt
  private readonly endStmt
  private readonly deleteQuietStmt

  constructor(db: Database) {
    this.changeStmt = db.prepare(
      'INSERT INTO song_changes (at, kind, path, title, artist, details) VALUES (?, ?, ?, ?, ?, ?)',
    )
    this.startStmt = db.prepare('INSERT INTO scans (started_by, started_at) VALUES (?, ?)')
    this.endStmt = db.prepare(`
      UPDATE scans SET finished_at = :finished_at, found = :found, added = :added, updated = :updated,
        moved = :moved, missing = :missing, back = :back, removed = :removed, kept = :kept,
        unreadable = :unreadable, error = :error
      WHERE id = :id`)
    // `unchanged` has no column.
    this.endStmt.setAllowUnknownNamedParameters(true)
    this.deleteQuietStmt = db.prepare(`
      DELETE FROM scans WHERE started_at < ? AND finished_at IS NOT NULL AND error IS NULL
        AND added = 0 AND updated = 0 AND moved = 0 AND missing = 0 AND back = 0 AND removed = 0 AND kept = 0`)
  }

  /** Write the entry for a change to a song, if it has one. Call in the transaction that makes the change. */
  record(before: SongRow | null, after: SongRow | null, at: number): ScanChange | null {
    const change = changeBetween(before, after)
    if (!change) return null
    const { path, title, artist } = (after ?? before)!
    const details = change.details && JSON.stringify(change.details)
    this.changeStmt.run(at, change.kind, path, title, artist, details)
    return change.kind
  }

  /** Returns the id of the scan, for `endScan`. */
  startScan(startedBy: ScanStarter, at: number): number {
    return Number(this.startStmt.run(startedBy, at).lastInsertRowid)
  }

  endScan(id: number, at: number, result: ScanResult, error: string | null = null): void {
    this.endStmt.run({ ...result, unreadable: JSON.stringify(result.unreadable), id, finished_at: at, error })
  }

  deleteQuietScans(now: number): void {
    this.deleteQuietStmt.run(now - QUIET_SCANS_KEPT.total('milliseconds'))
  }
}
