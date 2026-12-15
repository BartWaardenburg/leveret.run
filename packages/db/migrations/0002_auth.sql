-- D1 schema, version 2: passkeys, sessions, devices, WebAuthn challenges, and security events.
--
-- Design documents: docs/architecture/decisions/0009-auth.md and 0015-phone-first.md.
-- All tables are STRICT. Timestamps are INTEGER milliseconds since 1970-01-01 UTC.

CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_devices_user_id ON devices (user_id);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  device_label TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_passkeys_user_id ON passkeys (user_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;

CREATE INDEX idx_sessions_user_id ON sessions (user_id);

CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL,
  user_id TEXT,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_webauthn_challenges_expires_at ON webauthn_challenges (expires_at);

CREATE TABLE security_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  detail TEXT NOT NULL
) STRICT;

CREATE INDEX idx_security_events_user_created ON security_events (user_id, created_at);
