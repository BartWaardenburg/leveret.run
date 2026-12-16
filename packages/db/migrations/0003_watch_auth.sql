-- D1 schema, version 3: scoped sessions and watch credential link codes.
--
-- Design document: docs/architecture/decisions/0009-auth.md.
-- All tables are STRICT. Timestamps are INTEGER milliseconds since 1970-01-01 UTC.

ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';

CREATE TABLE watch_link_codes (
  code TEXT PRIMARY KEY NOT NULL,
  poll_secret_hash TEXT NOT NULL,
  device_label TEXT NOT NULL,
  status TEXT NOT NULL,
  user_id TEXT REFERENCES users(id),
  session_token_hash TEXT,
  handoff_token TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_watch_link_codes_expires_at ON watch_link_codes (expires_at);

CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
) STRICT;
