/** How often each song was played, a month at a time. Never who sang it, where or on what day. */

import type { Database } from './db/database'

/** Writes the table `song_plays`. */
export class PlayCounts {
  private readonly addStmt
  private readonly copyStmt
  private readonly deleteStmt

  constructor(db: Database) {
    this.addStmt = db.prepare(
      `INSERT INTO song_plays (song_id, month, plays) VALUES (?, ?, 1)
       ON CONFLICT (song_id, month) DO UPDATE SET plays = plays + 1`,
    )
    this.copyStmt = db.prepare(
      `INSERT INTO song_plays (song_id, month, plays) SELECT ?, month, plays FROM song_plays WHERE song_id = ?
       ON CONFLICT (song_id, month) DO UPDATE SET plays = plays + excluded.plays`,
    )
    this.deleteStmt = db.prepare('DELETE FROM song_plays WHERE song_id = ?')
  }

  /** `month` is like `2026-12`. */
  add(songId: string, month: string): void {
    this.addStmt.run(songId, month)
  }

  /**
   * Give a moved song its plays, added to those that the new place has from a file that was there before.
   * Callers pass two different ids, and call this in the transaction that moves the song.
   */
  move(fromId: string, toId: string): void {
    this.copyStmt.run(toId, fromId)
    this.deleteStmt.run(fromId)
  }
}
