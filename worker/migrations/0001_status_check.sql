-- The last check of GET /api/status. It has one row.
CREATE TABLE status_check (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Milliseconds since 1970.
  checked_at INTEGER NOT NULL,
  -- NULL until the first check has finished.
  storage_ok INTEGER
);
