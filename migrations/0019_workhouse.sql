-- The Workhouse (/workhouse): Anthony and his collaborators' story room. Nothing here
-- touches the client tables. Everything is a small JSON document with a kind.
CREATE TABLE IF NOT EXISTS work_members (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  alerts INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER,
  last_at TEXT,
  mailed_log INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS work_docs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  show_id TEXT,
  episode_id TEXT,
  data TEXT NOT NULL,
  -- 0 live, 1 in the trash, 2 upload not finished yet
  deleted INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_docs_live ON work_docs (deleted, kind);

CREATE TABLE IF NOT EXISTS work_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_versions_doc ON work_versions (doc_id, field, id);

CREATE TABLE IF NOT EXISTS work_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  email TEXT NOT NULL,
  body TEXT NOT NULL,
  timecode REAL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_comments_doc ON work_comments (doc_id, id);

CREATE TABLE IF NOT EXISTS work_votes (
  doc_id TEXT NOT NULL,
  email TEXT NOT NULL,
  PRIMARY KEY (doc_id, email)
);

CREATE TABLE IF NOT EXISTS work_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  doc_id TEXT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- One counter that goes up on every change, so an open page can ask "anything new?" cheaply.
CREATE TABLE IF NOT EXISTS work_rev (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL);
INSERT OR IGNORE INTO work_rev (id, n) VALUES (1, 1);
