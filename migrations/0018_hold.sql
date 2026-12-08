-- Hold new work: files Genvyd adds stay hidden from the client (and out of the new-work email)
-- until Genvyd watches them and presses "Send to client". Everything already in the portal
-- counts as sent.
ALTER TABLE files ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN released_at INTEGER;
ALTER TABLE files ADD COLUMN released_by TEXT;
CREATE INDEX IF NOT EXISTS files_held ON files(held, client_slug);
