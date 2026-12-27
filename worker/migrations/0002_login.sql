-- Who may log in. Times are milliseconds since 1970. Setup codes and tokens
-- are only stored as SHA-256, in base64url.

-- One row per setup code that was used. The last one counts.
CREATE TABLE setups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Two setups with the same code cannot both succeed.
  code_hash TEXT NOT NULL UNIQUE,
  -- The only address where the passkeys work, such as https://photos.example.com
  origin TEXT NOT NULL,
  -- The user in the eyes of the passkeys.
  user_handle TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Deleting a passkey also ends what someone started with it.
CREATE TABLE passkeys (
  -- The credential ID, in base64url.
  id TEXT PRIMARY KEY,
  setup_id INTEGER NOT NULL REFERENCES setups (id),
  -- COSE, in base64url.
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  -- A JSON list.
  transports TEXT NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

-- WITHOUT ROWID makes the check of a session one read, for every thumbnail.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  passkey_id TEXT NOT NULL REFERENCES passkeys (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_passkey ON sessions (passkey_id);

CREATE TABLE device_links (
  token_hash TEXT PRIMARY KEY,
  -- The passkey that allowed it.
  passkey_id TEXT NOT NULL REFERENCES passkeys (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX device_links_passkey ON device_links (passkey_id);

-- What a passkey has to sign. A row is deleted when the answer comes.
CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'setup', 'join', 'link')),
  -- The hash of the setup code, of the link or of the session it belongs to.
  subject TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
-- Strangers can add rows here, so finding the old ones must not read all.
CREATE INDEX challenges_expires ON challenges (expires_at);

-- How often someone without a login tried something in one minute.
CREATE TABLE attempts (
  client TEXT PRIMARY KEY,
  minute INTEGER NOT NULL,
  count INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX attempts_minute ON attempts (minute);
