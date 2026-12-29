-- Workhouse: read far fewer rows. Every doc carries the number the Workhouse will have after its
-- change is announced (work_rev + 1), so an open page can ask for "what changed since I looked"
-- instead of loading everything again. Set by triggers, so no write can forget it.
ALTER TABLE work_docs ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS work_docs_rev ON work_docs (rev);
-- Everything of one episode without walking the whole table.
CREATE INDEX IF NOT EXISTS work_docs_ep ON work_docs (episode_id, deleted);
CREATE TRIGGER IF NOT EXISTS work_docs_rev_i AFTER INSERT ON work_docs
BEGIN
  UPDATE work_docs SET rev = COALESCE((SELECT n FROM work_rev WHERE id = 1), 0) + 1 WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS work_docs_rev_u AFTER UPDATE ON work_docs
WHEN NEW.rev <= COALESCE((SELECT n FROM work_rev WHERE id = 1), 0)
BEGIN
  UPDATE work_docs SET rev = COALESCE((SELECT n FROM work_rev WHERE id = 1), 0) + 1 WHERE id = NEW.id;
END;
