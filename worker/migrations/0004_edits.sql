-- The edits of the photos. Devices write them first for themselves and then
-- here, see shared/edits.ts. Both go away together with the file they are for.

CREATE TABLE edits (
  photo_id TEXT PRIMARY KEY REFERENCES photos (id),
  -- The one of its files that was edited last.
  file TEXT NOT NULL REFERENCES files (hash) ON DELETE CASCADE,
  -- Goes up with every write. 0: steps are arriving, but nothing counts yet.
  -- NOT NULL matters here and below: library/edits.ts stops a transaction with it.
  revision INTEGER NOT NULL,
  -- A random id from the device that wrote last. NULL with revision 0.
  write TEXT,
  -- How many steps there are, and the position of the one that is shown.
  steps INTEGER NOT NULL,
  current INTEGER NOT NULL,
  -- Milliseconds since 1970, by the clock of the device.
  edited_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX edits_file ON edits (file);

CREATE TABLE edit_steps (
  photo_id TEXT NOT NULL REFERENCES edits (photo_id) ON DELETE CASCADE,
  -- From the device. The content of a step never changes.
  id TEXT NOT NULL,
  -- Counts from 0. NULL: it has arrived early, and the write that needs it has not.
  position INTEGER,
  -- JSON, as the device sent it. The Worker only knows its id.
  data TEXT NOT NULL,
  PRIMARY KEY (photo_id, id)
) WITHOUT ROWID;
