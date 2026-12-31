import type { SessionState } from '../src/shared/protocol'
import { isRoomCode, type RoomCode } from '../src/shared/rooms'
import { initialState } from '../src/shared/session'
import { parseSettings } from '../src/shared/settings'
import type { Database } from './db/database'

/** These are only about right now, so they are not saved. */
const LIVE_ONLY = { screens: undefined, scan: undefined, lastError: undefined, waiting: undefined }

/** Whether a change is worth saving. What a playing song reports every second is not; it is saved along with the rest. */
export function needsSaving(before: SessionState, after: SessionState): boolean {
  return (Object.keys(after) as (keyof SessionState)[]).some(
    (key) => after[key] !== before[key] && !(key in LIVE_ONLY) && key !== 'positionMs' && key !== 'skippable',
  )
}

export interface StoredRoom {
  code: RoomCode
  session: SessionState
  lastActiveAt: Temporal.Instant
}

/** Read a stored session, filling in what is missing. Settings are kept even if the rest is unreadable. */
function parseSession(text: string): SessionState {
  let raw: Partial<SessionState> | null
  try {
    raw = JSON.parse(text) as Partial<SessionState> | null
  } catch {
    raw = null
  }
  const fresh = initialState(parseSettings(raw?.settings))
  if (!raw || !Array.isArray(raw.queue)) return fresh
  return { ...fresh, ...raw, settings: fresh.settings }
}

/** Rooms and their sessions, kept across restarts. */
export class RoomStore {
  private readonly allStmt
  private readonly saveStmt
  private readonly touchStmt
  private readonly deleteStmt

  constructor(db: Database) {
    this.allStmt = db.prepare('SELECT code, session, last_active_at FROM rooms')
    this.saveStmt = db.prepare(
      `INSERT INTO rooms (code, session, last_active_at) VALUES (?, ?, ?)
       ON CONFLICT (code) DO UPDATE SET session = excluded.session`,
    )
    this.touchStmt = db.prepare('UPDATE rooms SET last_active_at = ? WHERE code = ?')
    this.deleteStmt = db.prepare('DELETE FROM rooms WHERE code = ?')
  }

  all(): StoredRoom[] {
    const rows = this.allStmt.all() as { code: string; session: string; last_active_at: number }[]
    return rows.flatMap(({ code, session, last_active_at }) =>
      isRoomCode(code)
        ? [
            {
              code,
              session: parseSession(session),
              lastActiveAt: Temporal.Instant.fromEpochMilliseconds(last_active_at),
            },
          ]
        : [],
    )
  }

  /** `now` is for a new room, as its time of last use. After that, only `touch` sets it. */
  save(code: RoomCode, state: SessionState, now: Temporal.Instant): void {
    this.saveStmt.run(code, JSON.stringify({ ...state, ...LIVE_ONLY }), now.epochMilliseconds)
  }

  touch(code: RoomCode, now: Temporal.Instant): void {
    this.touchStmt.run(now.epochMilliseconds, code)
  }

  delete(code: RoomCode): void {
    this.deleteStmt.run(code)
  }
}
