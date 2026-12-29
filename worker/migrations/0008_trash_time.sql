-- Photos in the trash are erased after 30 days, see library/expire.ts.

-- Before this, nothing in the trash is erased by itself, in milliseconds since
-- 1970. What was there before anyone could see how long it stays gets a week.
-- Also set when someone puts back an older copy of the database (docs/deploy.md).
ALTER TABLE library ADD COLUMN trash_kept_until INTEGER NOT NULL DEFAULT 0;
UPDATE library SET trash_kept_until = (unixepoch() + 7 * 86400) * 1000;
