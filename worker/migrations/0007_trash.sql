-- The trash. Only new columns with a constant default, new tables, and indexes
-- of what is in the trash, so none of the photos that are there is written.
--
-- A photo has at most one of these states, in this order:
--
-- 1. In the trash: `trashed_at` is set. Everything of it is still there.
-- 2. Being erased: `erase_at` is set as well. Nobody can give it back anymore,
--    and its files may already be gone. See library/erase.ts.
-- 3. Gone: `deleted` is 1, and only the row is left.

-- When the cloud heard of the deletion, in milliseconds since 1970.
ALTER TABLE photos ADD COLUMN trashed_at INTEGER;
-- When the next request may go on with erasing it, in milliseconds since 1970.
-- As long as one is at work, that is in the future.
ALTER TABLE photos ADD COLUMN erase_at INTEGER;

-- Partial, so that writing a photo that is not in the trash costs nothing more.
CREATE INDEX photos_trashed ON photos (trashed_at, id) WHERE trashed_at IS NOT NULL;
CREATE INDEX photos_erasing ON photos (erase_at) WHERE erase_at IS NOT NULL;

-- Originals that may be in R2 although no photo has them: their upload ended
-- while the photo was being erased. Almost always empty.
CREATE TABLE strays (
  hash TEXT PRIMARY KEY,
  -- When someone should look, in milliseconds since 1970.
  clean_at INTEGER NOT NULL,
  -- 1: a request is deleting it from R2. Until the row is gone, no photo may
  -- get this file, or its new original would be deleted.
  leaving INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- What photos had when they were deleted for good, also when another one has it
-- again. So a device can tell a file that someone has deleted from one that the
-- library has never had or has lost. Goes back together with the rest when
-- someone puts back an older copy of the database.
CREATE TABLE erased_files (
  hash TEXT PRIMARY KEY
) WITHOUT ROWID;
