-- D1 schema, version 6: the last use of a passkey, for the list in the settings.
--
-- Design document: docs/architecture/decisions/0009-auth.md.

-- INTEGER milliseconds since 1970-01-01 UTC: the last sign-in or passkey check.
-- NULL: no use is known, for a new passkey and for a passkey from before this
-- version.
ALTER TABLE passkeys ADD COLUMN last_used_at INTEGER;
