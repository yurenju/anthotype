-- Every file of a photo has steps of its own. Before, a photo had one set, for
-- the file in `edits.file`. These keep their file, with everything about them.
--
-- The tables are built anew, because SQLite cannot change a primary key. The
-- order matters: dropping `edits` deletes its rows, and that would take along
-- the rows of every table that refers to it. So everything is copied first, and
-- the old steps go before what they refer to.
--
-- The Worker from before runs for a moment longer. It can still list photos and
-- read them. It cannot read or write steps, because they are found by the file
-- now. Nothing of such a write stays, and the device sends it again.

CREATE TABLE file_edits (
  file TEXT PRIMARY KEY REFERENCES files (hash) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos (id),
  -- All of these are as in 0004 and 0005.
  revision INTEGER NOT NULL,
  write TEXT,
  steps INTEGER NOT NULL,
  current INTEGER NOT NULL,
  edited_at INTEGER NOT NULL,
  pictured TEXT,
  edited_thumbnail TEXT,
  edited_preview TEXT,
  edited_ratio INTEGER,
  edited_color INTEGER
) WITHOUT ROWID;
INSERT INTO file_edits (file, photo_id, revision, write, steps, current, edited_at, pictured,
    edited_thumbnail, edited_preview, edited_ratio, edited_color)
  SELECT file, photo_id, revision, write, steps, current, edited_at, pictured,
    edited_thumbnail, edited_preview, edited_ratio, edited_color
  FROM edits;

CREATE TABLE file_steps (
  file TEXT NOT NULL REFERENCES file_edits (file) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER,
  data TEXT NOT NULL,
  PRIMARY KEY (file, id)
) WITHOUT ROWID;
INSERT INTO file_steps (file, id, position, data)
  SELECT edits.file, edit_steps.id, position, data
  FROM edits JOIN edit_steps ON edit_steps.photo_id = edits.photo_id;

DROP TABLE edit_steps;
DROP TABLE edits;
-- This also changes what the steps refer to.
ALTER TABLE file_edits RENAME TO edits;
ALTER TABLE file_steps RENAME TO edit_steps;
CREATE INDEX edits_photo ON edits (photo_id);
