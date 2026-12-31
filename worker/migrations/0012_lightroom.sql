-- What was brought over from Lightroom. Only a new table, so nothing that is
-- there is written. How it is used is in library/lightroom.ts.

CREATE TABLE lightroom_photos (
  -- What Lightroom calls the photo. The same in the catalogs of all computers.
  id TEXT PRIMARY KEY,
  -- Of the file that came. Its row in `files` goes away when someone deletes the
  -- photo for good, but this one stays, so that the photo does not come back.
  hash TEXT NOT NULL,
  -- Random, from the request that has written this row. So that request can tell
  -- it from those that were there before.
  request TEXT NOT NULL,
  -- What Lightroom said, as in `photos`. NULL: someone had already said
  -- something else here, so it was not used.
  flag INTEGER,
  stars INTEGER,
  -- 1: these were brought over as well.
  albums INTEGER NOT NULL DEFAULT 0,
  turned INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
-- For the other file of the same photo.
CREATE INDEX lightroom_photos_hash ON lightroom_photos (hash);
