-- D1 schema, version 7: indexes for foreign-key deletes and account purge.
--
-- Design documents: docs/architecture/decisions/0009-auth.md and 0012-notifications-and-background.md.

-- Covers foreign-key checks on `DELETE FROM devices` and device-scoped session revocations.
CREATE INDEX idx_sessions_device_id ON sessions (device_id);

-- Covers foreign-key checks on `DELETE FROM users` and user-scoped watch link cleanup.
CREATE INDEX idx_watch_link_codes_user_id ON watch_link_codes (user_id)
  WHERE user_id IS NOT NULL;

-- Covers foreign-key checks on `DELETE FROM mcp_tokens`.
CREATE INDEX idx_mcp_audit_token_id ON mcp_audit (token_id);

-- Covers user-scoped cleanup during account purge without indexing anonymous login challenges.
CREATE INDEX idx_webauthn_challenges_user_id ON webauthn_challenges (user_id)
  WHERE user_id IS NOT NULL;
