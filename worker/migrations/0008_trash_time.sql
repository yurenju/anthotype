-- Photos in the trash are erased after 30 days, see library/expire.ts.

-- Before this, nothing in the trash is erased by itself, in milliseconds since
-- 1970. NULL: it has not begun, and nothing is erased at all. The Worker then
-- gives a week, so that everyone can see how long the photos stay. It is not
-- done here, because the new Worker may come much later than its tables.
-- Someone who puts back an older copy of the database sets it to NULL again
-- (docs/deploy.md).
ALTER TABLE library ADD COLUMN trash_kept_until INTEGER;
