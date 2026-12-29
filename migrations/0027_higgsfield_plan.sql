-- Workhouse: which Higgsfield plan each person is on and how many credits were left when their
-- Claude last looked, so the Spend page can show dollars without anyone typing a price.
ALTER TABLE work_members ADD COLUMN hf_plan TEXT;
ALTER TABLE work_members ADD COLUMN hf_yearly INTEGER;
ALTER TABLE work_members ADD COLUMN hf_left REAL;
ALTER TABLE work_members ADD COLUMN hf_at INTEGER;
