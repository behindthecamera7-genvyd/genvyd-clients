-- The Workhouse: people can fix their own comments. Keeps all existing data.
ALTER TABLE work_comments ADD COLUMN edited_at INTEGER;
