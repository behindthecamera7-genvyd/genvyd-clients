-- What one credit costs each person in US dollars, so the Workhouse can show spend as money too.
-- A number each person types in on the Spend page. Empty until they do.
ALTER TABLE work_members ADD COLUMN credit_usd REAL;
