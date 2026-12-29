-- Albums, and which photos are in them. Only new tables, so nothing that is
-- there is written. How they are used is in library/albums.ts.

CREATE TABLE albums (
  -- A random UUID from the device that made it. Never changes.
  id TEXT PRIMARY KEY,
  -- From the same numbers as `photos.change`, see library/changes.ts.
  change INTEGER NOT NULL,
  -- Albums may have the same name.
  name TEXT NOT NULL,
  -- The photo that stands for it. NULL: the newest one that is in it.
  cover TEXT,
  -- 1: someone has deleted it. The row and its rows in `album_photos` stay, so
  -- that other devices learn about it and so that it can come back.
  deleted INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE UNIQUE INDEX albums_change ON albums (change);

-- There is no index by photo, because it would make every row cost more to
-- write. Only deleting a photo for good looks for it, in one album after the other.
CREATE TABLE album_photos (
  album_id TEXT NOT NULL REFERENCES albums (id),
  -- Also while it is in the trash. The row goes away when it is deleted for good.
  photo_id TEXT NOT NULL REFERENCES photos (id),
  change INTEGER NOT NULL,
  -- 0: it was taken out. The row stays, so that other devices learn about it.
  present INTEGER NOT NULL,
  PRIMARY KEY (album_id, photo_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX album_photos_change ON album_photos (change);
