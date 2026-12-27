-- The Workhouse engine: every paid try at a clip, so the spending cap on an episode is checked in one place.
CREATE TABLE IF NOT EXISTS work_takes (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL,
  shot_id TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  what TEXT NOT NULL DEFAULT '',
  credits REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'out',   -- out (being made), good, bad, free (failed, nothing charged)
  why TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS work_takes_ep ON work_takes (episode_id, created_at);
