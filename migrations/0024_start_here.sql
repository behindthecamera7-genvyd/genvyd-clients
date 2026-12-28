-- Starting your own Claude from a button in the Workhouse, and what it was asked to do.
CREATE TABLE IF NOT EXISTS work_start (
  email TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  sealed TEXT NOT NULL,          -- the start code, encrypted; never sent back to the page and never in backups
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS work_jobs (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',   -- waiting, working, done, failed, stopped
  said TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_jobs_who ON work_jobs (email, status, created_at);
