-- The photos and their files. "Local time" below is what the clock on the wall
-- showed, in milliseconds since 1970 as if that place were in UTC. Cameras
-- often do not say their time zone, and photos are sorted and grouped by it.
-- Other times are real milliseconds since 1970.

CREATE TABLE library (
  -- It always has one row.
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The highest change number that was ever given out. NOT NULL matters:
  -- library/add.ts uses it to stop a transaction.
  last_change INTEGER NOT NULL,
  -- Random. Change numbers only mean something together with it: whoever puts
  -- back an older copy of the database gives it a new one (docs/deploy.md),
  -- because the numbers since that copy are going to be used again.
  library_id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
);
INSERT INTO library (id, last_change) VALUES (1, 0);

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
  -- The part of the name that all its files share, `shotOf` in shared/photos.ts.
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
-- With the time, because the names of cameras repeat.
CREATE INDEX photos_shot ON photos (shot, taken_at) WHERE deleted = 0;

CREATE TABLE files (
  -- SHA-256 of the content, in hex. The original in R2 has the same name.
  hash TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos (id),
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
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
-- For the quick check before an import.
CREATE INDEX files_name ON files (name, size, captured_at);

-- Which photos had a file in an import, also one that was known before. Only
-- needed while that import runs, to put files without a capture time together.
CREATE TABLE imports (
  -- A random UUID from the device.
  import_id TEXT NOT NULL,
  -- As in `photos`.
  shot TEXT NOT NULL,
  photo_id TEXT NOT NULL REFERENCES photos (id),
  PRIMARY KEY (import_id, shot, photo_id)
) WITHOUT ROWID;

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
