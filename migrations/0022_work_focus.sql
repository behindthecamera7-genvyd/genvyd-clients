-- The Workhouse: a simple view for people who want less on screen, and what each person is working on.
ALTER TABLE work_members ADD COLUMN view TEXT NOT NULL DEFAULT '';
ALTER TABLE work_members ADD COLUMN focus TEXT NOT NULL DEFAULT '';
