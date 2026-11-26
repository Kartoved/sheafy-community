export const schema = [
  `CREATE TABLE IF NOT EXISTS feeds (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT DEFAULT '',
    avatar TEXT DEFAULT NULL,
    color TEXT DEFAULT '#3b82f6',
    encryption_key TEXT DEFAULT NULL,
    key_index INTEGER DEFAULT NULL,
    is_shared BOOLEAN DEFAULT 0,
    is_archived BOOLEAN DEFAULT 0,
    created_at INTEGER DEFAULT 0
  );`,
  `SELECT crsql_as_crr('feeds');`,

  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT DEFAULT NULL,
    author_id TEXT DEFAULT 'local-user',
    content TEXT DEFAULT '',
    sort_key TEXT DEFAULT '',
    properties TEXT DEFAULT '{}',
    view_mode TEXT DEFAULT 'list',
    feed_id TEXT DEFAULT NULL,
    created_at INTEGER DEFAULT 0,
    updated_at INTEGER DEFAULT 0,
    is_deleted BOOLEAN DEFAULT 0,
    is_pinned INTEGER DEFAULT 0
  );`,
  `CREATE INDEX IF NOT EXISTS idx_notes_parent_sort ON notes(parent_id, sort_key);`,
  `CREATE INDEX IF NOT EXISTS idx_notes_feed ON notes(feed_id);`,
  // NO covering index for the dashboard aggregator's scan. It was tried and
  // measured, and it made things six times WORSE — see the migration that drops
  // idx_notes_aggregate below for the numbers and the reason.
  `SELECT crsql_as_crr('notes');`,

  `CREATE TABLE IF NOT EXISTS links (
    source_id TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (source_id, target_id)
  );`,
  `SELECT crsql_as_crr('links');`,

  // Sync configuration — device-local, NOT a CRDT replica
  `CREATE TABLE IF NOT EXISTS sync_relays (
    url TEXT PRIMARY KEY NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    last_db_version INTEGER NOT NULL DEFAULT 0,
    last_event_at INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL DEFAULT 0
  );`,

  // Per-user settings (synced via CRDT — nickname, preferences)
  `CREATE TABLE IF NOT EXISTS user_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT DEFAULT ''
  );`,
  `SELECT crsql_as_crr('user_settings');`,

  // Feed membership / roles for shared feeds
  `CREATE TABLE IF NOT EXISTS feed_members (
    feed_id TEXT NOT NULL DEFAULT '',
    pubkey TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'reader',
    added_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (feed_id, pubkey)
  );`,
  `SELECT crsql_as_crr('feed_members');`,
];

// Migrations for existing databases — run after schema creation
export const migrations = [
  // v2: Per-feed encryption keys and sharing
  `ALTER TABLE feeds ADD COLUMN encryption_key TEXT DEFAULT NULL;`,
  `ALTER TABLE feeds ADD COLUMN key_index INTEGER DEFAULT NULL;`,
  `ALTER TABLE feeds ADD COLUMN is_shared BOOLEAN DEFAULT 0;`,
  // v3: Feed archiving
  `ALTER TABLE feeds ADD COLUMN is_archived BOOLEAN DEFAULT 0;`,
  // v4: Pinned notes
  `ALTER TABLE notes ADD COLUMN is_pinned INTEGER DEFAULT 0;`,
  // v5: Remove the aggregator "covering" index. It shipped briefly and has to
  // be dropped from any DB that got it.
  //
  // The idea was sound on paper — put every column the dashboard scan touches
  // into one index so it never opens a table page — and SQLite did use it
  // ("SEARCH notes USING COVERING INDEX"). Measured on a real OPFS database of
  // 1620 notes, cold, it was a catastrophe:
  //
  //     without index   670ms
  //     with index     4025ms      (schema 43ms, so this is the scan itself)
  //
  // Warm, both were ~26ms, which is why a console-driven benchmark saw nothing
  // and an in-memory one saw a small win. Only the first scan after a reload
  // tells the truth.
  //
  // The premise was simply wrong: SQLite pushes long values into overflow
  // pages, so `content` was never being read by a scan that does not select it
  // — there was no table-page cost to avoid. The index only added pages of its
  // own, keyed on `properties` (a ~200-byte random-looking ciphertext), and
  // reading those cost far more than the scan it replaced.
  //
  // Creating it also cost ~3s of extra startup, once, on every existing DB.
  `DROP INDEX IF EXISTS idx_notes_aggregate;`,
];
