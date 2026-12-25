-- The Workhouse: people connect their own Claude (connect.genvyd.com). Only fingerprints of
-- codes and tokens are kept, never the real ones. Keeps all existing data.
CREATE TABLE IF NOT EXISTS work_codes (
  hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  app TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS work_grants (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  app TEXT NOT NULL,
  client_id TEXT NOT NULL,
  access_hash TEXT NOT NULL,
  access_until INTEGER NOT NULL,
  refresh_hash TEXT NOT NULL,
  old_refresh_hash TEXT,
  rotated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS work_grants_access ON work_grants (access_hash);
CREATE INDEX IF NOT EXISTS work_grants_email ON work_grants (email);
-- One random key, made on first use, that signs short-lived download links.
CREATE TABLE IF NOT EXISTS work_keys (name TEXT PRIMARY KEY, value TEXT NOT NULL);
