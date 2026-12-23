-- D1 schema, version 5: the passkey check before a sensitive action.
--
-- Design document: docs/architecture/decisions/0009-auth.md.

-- INTEGER milliseconds since 1970-01-01 UTC. NULL: no check is known, for a
-- watch credential and for a session from before this version.
ALTER TABLE sessions ADD COLUMN passkey_checked_at INTEGER;

-- The session that asked for the challenge of a passkey check. NULL for a
-- registration and a sign-in, which have no session yet.
ALTER TABLE webauthn_challenges ADD COLUMN token_hash TEXT;

-- 1: this passkey verified its user at least one time, with a finger, a face or
-- a PIN. A passkey check then always needs that verification. 0: no such use
-- is known. The value only goes from 0 to 1.
ALTER TABLE passkeys ADD COLUMN user_verified INTEGER NOT NULL DEFAULT 0
  CHECK (user_verified IN (0, 1));
