-- Which album here an album of Lightroom has become. Only a new table, so
-- nothing that is there is written. How it is used is in
-- library/lightroom-albums.ts.

CREATE TABLE lightroom_albums (
  -- What Lightroom calls it.
  id TEXT PRIMARY KEY,
  -- Of `albums`. Without `REFERENCES`, because this row is written first: it
  -- decides which album is added. Someone may have given it another name since
  -- then, or deleted it. This row stays, so that the album does not come back.
  album_id TEXT NOT NULL,
  -- 1: its cover has had its turn. 0 while the photo for it has not come.
  covered INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
