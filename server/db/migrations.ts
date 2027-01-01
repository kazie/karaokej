/**
 * Ordered schema migrations. Never edit a released migration; append a new one.
 * The index in this array + 1 is the schema version stored in `PRAGMA user_version`.
 */
export const MIGRATIONS: readonly string[] = [
  /* 1: song catalog with full-text search */ `
  CREATE TABLE songs (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    error TEXT
  );
  CREATE INDEX songs_by_name ON songs (artist COLLATE NOCASE, title COLLATE NOCASE);
  CREATE INDEX songs_by_category ON songs (category, artist COLLATE NOCASE, title COLLATE NOCASE);

  CREATE VIRTUAL TABLE songs_fts USING fts5(
    title, artist, album, path,
    content = 'songs',
    content_rowid = 'rowid',
    tokenize = 'unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER songs_ai AFTER INSERT ON songs BEGIN
    INSERT INTO songs_fts (rowid, title, artist, album, path)
    VALUES (new.rowid, new.title, new.artist, new.album, new.path);
  END;
  CREATE TRIGGER songs_ad AFTER DELETE ON songs BEGIN
    INSERT INTO songs_fts (songs_fts, rowid, title, artist, album, path)
    VALUES ('delete', old.rowid, old.title, old.artist, old.album, old.path);
  END;
  CREATE TRIGGER songs_au AFTER UPDATE ON songs BEGIN
    INSERT INTO songs_fts (songs_fts, rowid, title, artist, album, path)
    VALUES ('delete', old.rowid, old.title, old.artist, old.album, old.path);
    INSERT INTO songs_fts (rowid, title, artist, album, path)
    VALUES (new.rowid, new.title, new.artist, new.album, new.path);
  END;
  `,
  /* 2: session settings, one JSON value per key */ `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  /* 3: second-level folder, backfilled from the path */ `
  ALTER TABLE songs ADD COLUMN subcategory TEXT NOT NULL DEFAULT '';
  -- Only nested songs change; the rest keep the default ''. Same rule as folderOf in src/shared/folders.ts.
  UPDATE songs
    SET subcategory = (SELECT substr(rest, 1, instr(rest, '/') - 1) FROM (SELECT substr(path, instr(path, '/') + 1) AS rest))
    WHERE path GLOB '*/*/*';
  CREATE INDEX songs_by_subcategory
    ON songs (category, subcategory, artist COLLATE NOCASE, title COLLATE NOCASE);
  `,
  /* 4: rooms, each with its session as JSON; the settings so far become the main room's */ `
  CREATE TABLE rooms (
    code TEXT PRIMARY KEY,
    session TEXT NOT NULL,
    last_active_at INTEGER NOT NULL
  );
  INSERT INTO rooms (code, session, last_active_at)
    SELECT 'main', json_object('settings', json_group_object(key, json(value))), 0
    FROM settings WHERE json_valid(value);
  DROP TABLE settings;
  `,
  /* 5: the format of music that browsers can't play; no file has this time, so the next scan reads them all */ `
  ALTER TABLE songs ADD COLUMN unplayable TEXT;
  UPDATE songs SET mtime_ms = -1;
  `,
  /* 6: songs whose file is gone stay for a while; the next scan reads all files again, for their fingerprints */ `
  -- When a scan first found that the file is gone; NULL while it is there
  ALTER TABLE songs ADD COLUMN missing_since INTEGER;
  ALTER TABLE songs ADD COLUMN fingerprint TEXT;
  `,
  /* 7: the history of the library, which starts with the songs that are there */ `
  CREATE TABLE scans (
    id INTEGER PRIMARY KEY,
    started_by TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    -- NULL while it runs, and for good if the server stopped before it was done.
    finished_at INTEGER,
    found INTEGER NOT NULL DEFAULT 0,
    added INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL DEFAULT 0,
    moved INTEGER NOT NULL DEFAULT 0,
    missing INTEGER NOT NULL DEFAULT 0,
    back INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0,
    kept INTEGER NOT NULL DEFAULT 0,
    -- JSON array of paths
    unreadable TEXT NOT NULL DEFAULT '[]',
    error TEXT
  );
  CREATE INDEX scans_by_time ON scans (started_at);

  CREATE TABLE song_changes (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    -- JSON: the old and new value of each field that differs
    details TEXT
  );
  CREATE INDEX song_changes_by_time ON song_changes (at);

  -- NULL: from before this was recorded
  ALTER TABLE songs ADD COLUMN added_at INTEGER;
  -- Why the file can't be read just now. Unlike error, which means that the file itself is damaged.
  ALTER TABLE songs ADD COLUMN read_error TEXT;
  -- A scan used to put why it couldn't read a new file into error, as Node words it: "EACCES: …".
  UPDATE songs SET read_error = error, error = NULL WHERE fingerprint IS NULL AND error GLOB 'E[A-Z]*: *';

  INSERT INTO song_changes (at, kind, path, title, artist)
    SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER), 'existing', path, title, artist
    FROM songs ORDER BY path;
  `,
  /* 8: how often songs were played. No reference to songs: the counts of a removed file stay, in case it comes back */ `
  CREATE TABLE song_plays (
    song_id TEXT NOT NULL,
    -- e.g. 2026-12
    month TEXT NOT NULL,
    plays INTEGER NOT NULL,
    PRIMARY KEY (song_id, month)
  ) WITHOUT ROWID;
  `,
  /* 9: files that were only partly copied are found; no file has this time, so the next scan reads them all */ `
  UPDATE songs SET mtime_ms = -1;
  `,
  /* 10: every room has a code now; the main room goes, with its queue and settings */ `
  DELETE FROM rooms WHERE code = 'main';
  `,
]
