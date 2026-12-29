-- What someone has said about a photo. Only new columns with a constant
-- default, so SQLite does not write any of the rows that are there.

-- 1: keep it, -1: rejected, which does not delete it, 0: nobody has said anything.
ALTER TABLE photos ADD COLUMN flag INTEGER NOT NULL DEFAULT 0;
-- How good it is, from 1 to 5. 0: nobody has said anything.
ALTER TABLE photos ADD COLUMN stars INTEGER NOT NULL DEFAULT 0;
