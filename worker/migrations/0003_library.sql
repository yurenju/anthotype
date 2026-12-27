-- The photos and their files. "Local time" below is what the clock on the wall
-- showed, in milliseconds since 1970 as if that place were in UTC. Cameras
-- often do not say their time zone, and photos are sorted and grouped by it.
-- Other times are real milliseconds since 1970.

CREATE TABLE library (
  -- It has one row, or none before the first photo.
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The highest change number that was ever given out. NOT NULL matters:
  -- library/register.ts uses it to stop a transaction.
  last_change INTEGER NOT NULL
);

CREATE TABLE photos (
  -- A random UUID from the device that added it. Never changes.
  id TEXT PRIMARY KEY,
  -- Every write that others have to see gives the photo a new number, in the
  -- same transaction. See library/changes.ts.
  change INTEGER NOT NULL,
  -- 1: the photo is gone for good. The row has to stay, so that devices and
  -- backups learn about it. Its rows in `files` go away in the same transaction.
  -- A trash that can give photos back needs a column of its own.
  deleted INTEGER NOT NULL DEFAULT 0,
  -- Of its first file.
  name TEXT NOT NULL,
  -- The name before the first dot, which the files of one photo share.
  shot TEXT NOT NULL,
  -- Local time.
  taken_at INTEGER NOT NULL,
  -- 0: no file has a capture time, so it is when the first one was modified.
  taken_by_camera INTEGER NOT NULL,
  -- Minutes east of UTC when it was taken, if a file says so.
  utc_offset INTEGER,
  -- Whether this app can draw one of the files.
  displayable INTEGER NOT NULL,
  -- How many of its files are not backed up yet.
  waiting INTEGER NOT NULL,
  -- Width / height, in thousandths.
  ratio INTEGER,
  -- 0xRRGGBB, shown until the thumbnail has loaded.
  color INTEGER,
  -- Names of the images in R2, see library/images.ts.
  thumbnail TEXT,
  preview TEXT
) WITHOUT ROWID;
CREATE UNIQUE INDEX photos_change ON photos (change);
CREATE INDEX photos_taken ON photos (taken_at, id) WHERE deleted = 0;
CREATE INDEX photos_shot ON photos (shot) WHERE deleted = 0;

CREATE TABLE files (
  -- SHA-256 of the content, in hex. The original in R2 has the same name.
  hash TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos (id),
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  import_id TEXT NOT NULL,
  -- 'jpeg', 'tiff', 'raw' or 'other'
  kind TEXT NOT NULL,
  displayable INTEGER NOT NULL,
  -- Local time. NULL when the file does not say it.
  captured_at INTEGER,
  utc_offset INTEGER,
  -- JSON, `FileDetails` in shared/library.ts.
  details TEXT NOT NULL,
  -- When R2 had the complete original and had checked its hash. NULL until then.
  stored_at INTEGER
) WITHOUT ROWID;
CREATE INDEX files_photo ON files (photo_id);

-- How many photos each month has, for example 202612. Counting them would read
-- the whole library whenever someone opens it.
CREATE TABLE months (
  month INTEGER PRIMARY KEY,
  photos INTEGER NOT NULL
);

-- Originals on their way, in parts. A row goes away when its upload ends.
CREATE TABLE uploads (
  -- A random UUID from the device.
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  -- What R2 calls the multipart upload.
  r2_id TEXT NOT NULL,
  -- JSON: the ETag of every part that R2 has, by its number.
  parts TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
