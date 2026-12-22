-- D1 schema, version 4: the account deletion queue, purge audit records, and MCP tokens.
--
-- Design documents: docs/architecture/decisions/0009-auth.md and 0012-notifications-and-background.md.
-- All tables are STRICT. Timestamps are INTEGER milliseconds since 1970-01-01 UTC.

-- One row per account with a scheduled deletion. The user store keeps the
-- deletion state of the user; this table lets the hourly purge find the due
-- accounts without a call to each store. `status` is `scheduled` until a
-- purge run claims the row with one conditional UPDATE, then `purging`. A
-- cancel deletes only a `scheduled` row, so it cannot undo a started purge.
-- `claimed_at` is the time of the claim. The run that deletes the data
-- waits until in-flight requests of the account have ended.
CREATE TABLE account_deletion_queue (
  user_id TEXT PRIMARY KEY NOT NULL,
  scheduled_for INTEGER NOT NULL,
  requested_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'purging')),
  claimed_at INTEGER
) STRICT;

CREATE INDEX idx_account_deletion_queue_scheduled_for ON account_deletion_queue (scheduled_for);

-- One row per purged account. The row stays after the purge as the audit
-- record, so it has no foreign key to `users`. `objects_deleted` counts the
-- R2 objects that the completing run deleted, not those of a failed run.
CREATE TABLE account_purges (
  user_id TEXT PRIMARY KEY NOT NULL,
  scheduled_for INTEGER NOT NULL,
  completed_at INTEGER NOT NULL,
  objects_deleted INTEGER NOT NULL
) STRICT;

CREATE TABLE mcp_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
) STRICT;

CREATE INDEX idx_mcp_tokens_user_id ON mcp_tokens (user_id);

CREATE TABLE mcp_audit (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_id TEXT NOT NULL REFERENCES mcp_tokens(id),
  tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_mcp_audit_user_created ON mcp_audit (user_id, created_at);
