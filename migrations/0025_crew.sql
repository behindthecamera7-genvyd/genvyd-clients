-- The crew's diary: one row each time an agent takes a job, so the Crew page can show who is working
-- and what each one made. It is only for looking at. Nothing reads it to decide anything.
CREATE TABLE IF NOT EXISTS work_turns (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL,
  role TEXT NOT NULL,                  -- script, board, wire, place, frame, clip, cut, check
  email TEXT NOT NULL,                 -- whose Claude it was
  about TEXT NOT NULL DEFAULT '',      -- a shot id or the name of a place, when the job is about one
  what TEXT NOT NULL DEFAULT '',       -- in plain words: "Start picture for shot 3"
  ref TEXT NOT NULL DEFAULT '',        -- the file it made, if any
  status TEXT NOT NULL DEFAULT 'on',   -- on (working), done, bad (thrown out), left (never came back)
  own INTEGER,                         -- 1 a separate agent did it, 0 the helper did it itself, NULL not said
  why TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  at INTEGER NOT NULL,                 -- when it was last heard from
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS work_turns_ep ON work_turns (episode_id, created_at);
CREATE INDEX IF NOT EXISTS work_turns_new ON work_turns (created_at);
