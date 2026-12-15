-- D1 schema, version 1: the accounts database.
--
-- Design documents: docs/architecture/decisions/0015-phone-first.md and 0009-auth.md.
-- This database holds accounts, passkeys, sessions and devices. The data of one
-- user goes to the store of that user, not to this database.
--
-- Type rules:
--   Identifier    TEXT.
--   Timestamp     INTEGER, milliseconds since 1970-01-01 UTC. Columns end in `_at`.
--
-- All tables are STRICT.

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
