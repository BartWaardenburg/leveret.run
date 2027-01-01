/**
 * Verification of the D1 accounts schema indexes, foreign-key query plans,
 * and atomic revocation and token-verification paths.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { enqueueAccountDeletion } from "../src/account/purge.ts";
import {
  type AccountsSql,
  revokeSessionBatch,
  revokeUserSessionByDeviceId,
} from "../src/auth/store.ts";
import { makeMcpTokenService } from "../src/mcp/tokens.ts";
import { makeAccountsSql, openAccountsDb } from "./support/accounts.ts";

const explainDetails = (sql: AccountsSql, query: string) =>
  Effect.map(sql.query(`EXPLAIN QUERY PLAN ${query}`), (rows) =>
    Arr.join("\n")(
      Arr.map(rows, (row) => (typeof row["detail"] === "string" ? row["detail"] : "")),
    ),
  );

describe("D1 accounts database indexes and foreign keys", () => {
  it.effect("covers all foreign-key parent deletes and cleanup queries with indexes", () =>
    Effect.gen(function* () {
      const sql = makeAccountsSql(yield* openAccountsDb);
      expect(yield* sql.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
      expect(yield* sql.query("PRAGMA foreign_key_check")).toEqual([]);

      const deleteUsersPlan = yield* explainDetails(sql, "DELETE FROM users WHERE id = 'user-1'");
      expect(deleteUsersPlan).not.toContain("SCAN ");
      expect(deleteUsersPlan).toContain("idx_watch_link_codes_user_id");

      const deleteDevicesPlan = yield* explainDetails(
        sql,
        "DELETE FROM devices WHERE user_id = 'user-1'",
      );
      expect(deleteDevicesPlan).not.toContain("SCAN ");
      expect(deleteDevicesPlan).toContain("idx_sessions_device_id");

      const deleteTokensPlan = yield* explainDetails(
        sql,
        "DELETE FROM mcp_tokens WHERE user_id = 'user-1'",
      );
      expect(deleteTokensPlan).not.toContain("SCAN ");
      expect(deleteTokensPlan).toContain("idx_mcp_audit_token_id");

      const challengesPlan = yield* explainDetails(
        sql,
        "DELETE FROM webauthn_challenges WHERE user_id = 'user-1'",
      );
      expect(challengesPlan).not.toContain("SCAN ");
      expect(challengesPlan).toContain("idx_webauthn_challenges_user_id");
    }).pipe(Effect.scoped),
  );
});

describe("atomic D1 revocation and MCP verification", () => {
  it.effect("revokes a session by device atomically and emits one audit event on repeats", () =>
    Effect.gen(function* () {
      const sql = makeAccountsSql(yield* openAccountsDb);
      yield* sql.batch([
        { sql: "INSERT INTO users (id, created_at) VALUES ('user-1', 1)" },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES ('dev-1', 'user-1', 'Phone', 'web', 1)",
        },
        {
          sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('tok-1', 'user-1', 'dev-1', 1, 10000)",
        },
      ]);

      const first = yield* revokeUserSessionByDeviceId(sql, {
        userId: "user-1",
        deviceId: "dev-1",
        securityEventId: "ev-1",
        nowMs: 500,
      });
      const second = yield* revokeUserSessionByDeviceId(sql, {
        userId: "user-1",
        deviceId: "dev-1",
        securityEventId: "ev-2",
        nowMs: 600,
      });

      expect(first).toBe(true);
      expect(second).toBe(false);
      expect(
        yield* sql.query("SELECT revoked_at FROM sessions WHERE token_hash = 'tok-1'"),
      ).toEqual([{ revoked_at: 500 }]);
      expect(
        yield* sql.query("SELECT id, kind, detail FROM security_events WHERE user_id = 'user-1'"),
      ).toEqual([{ id: "ev-1", kind: "session_revoked", detail: "dev-1" }]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "enforces user scope, expiry, and single-event revocation across sessions on one device",
    () =>
      Effect.gen(function* () {
        const sql = makeAccountsSql(yield* openAccountsDb);
        yield* sql.batch([
          { sql: "INSERT INTO users (id, created_at) VALUES ('user-1', 1)" },
          { sql: "INSERT INTO users (id, created_at) VALUES ('user-2', 1)" },
          {
            sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES ('dev-1', 'user-1', 'Phone', 'web', 1)",
          },
          {
            sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES ('dev-exp', 'user-1', 'Old', 'web', 1)",
          },
          {
            sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('tok-a', 'user-1', 'dev-1', 1, 10000)",
          },
          {
            sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('tok-b', 'user-1', 'dev-1', 2, 10000)",
          },
          {
            sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('tok-exp', 'user-1', 'dev-exp', 1, 400)",
          },
        ]);

        // Another user cannot revoke user-1's device session.
        expect(
          yield* revokeUserSessionByDeviceId(sql, {
            userId: "user-2",
            deviceId: "dev-1",
            securityEventId: "ev-cross",
            nowMs: 500,
          }),
        ).toBe(false);

        // An expired session is not revoked and emits no audit event.
        expect(
          yield* revokeUserSessionByDeviceId(sql, {
            userId: "user-1",
            deviceId: "dev-exp",
            securityEventId: "ev-exp",
            nowMs: 500,
          }),
        ).toBe(false);

        expect(yield* sql.query("SELECT id FROM security_events")).toEqual([]);
        expect(
          yield* sql.query(
            "SELECT token_hash, revoked_at FROM sessions WHERE device_id = 'dev-1' ORDER BY token_hash",
          ),
        ).toEqual([
          { token_hash: "tok-a", revoked_at: null },
          { token_hash: "tok-b", revoked_at: null },
        ]);

        // Two active sessions on one device are both revoked with one audit event.
        expect(
          yield* revokeUserSessionByDeviceId(sql, {
            userId: "user-1",
            deviceId: "dev-1",
            securityEventId: "ev-both",
            nowMs: 500,
          }),
        ).toBe(true);
        expect(
          yield* sql.query(
            "SELECT token_hash, revoked_at FROM sessions WHERE device_id = 'dev-1' ORDER BY token_hash",
          ),
        ).toEqual([
          { token_hash: "tok-a", revoked_at: 500 },
          { token_hash: "tok-b", revoked_at: 500 },
        ]);
        expect(
          yield* sql.query("SELECT id, kind, detail FROM security_events WHERE user_id = 'user-1'"),
        ).toEqual([{ id: "ev-both", kind: "session_revoked", detail: "dev-1" }]);
      }).pipe(Effect.scoped),
  );

  it.effect("does not duplicate logout events or overwrite revoked_at on repeated logout", () =>
    Effect.gen(function* () {
      const sql = makeAccountsSql(yield* openAccountsDb);
      yield* sql.batch([
        { sql: "INSERT INTO users (id, created_at) VALUES ('user-1', 1)" },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES ('dev-1', 'user-1', 'Watch', 'watch', 1)",
        },
        {
          sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('tok-1', 'user-1', 'dev-1', 1, 10000)",
        },
      ]);

      yield* revokeSessionBatch(sql, {
        tokenHash: "tok-1",
        userId: "user-1",
        securityEventId: "ev-1",
        nowMs: 500,
      });
      yield* revokeSessionBatch(sql, {
        tokenHash: "tok-1",
        userId: "user-1",
        securityEventId: "ev-2",
        nowMs: 900,
      });

      expect(
        yield* sql.query("SELECT revoked_at FROM sessions WHERE token_hash = 'tok-1'"),
      ).toEqual([{ revoked_at: 500 }]);
      expect(
        yield* sql.query("SELECT id, kind FROM security_events WHERE user_id = 'user-1'"),
      ).toEqual([{ id: "ev-1", kind: "session_logout" }]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "revokes MCP tokens idempotently with one audit event and rejects tokens during purge",
    () =>
      Effect.gen(function* () {
        const sql = makeAccountsSql(yield* openAccountsDb);
        yield* sql.execute("INSERT INTO users (id, created_at) VALUES ('user-1', 1)");
        const tokens = makeMcpTokenService(sql);

        yield* TestClock.setTime(1000);
        const created = yield* tokens.create("user-1", "Desk", ["read_runs"]);

        yield* TestClock.setTime(2500);
        expect(yield* tokens.verify(created.plaintext)).toMatchObject({
          tokenId: created.token.id,
          userId: "user-1",
        });
        yield* TestClock.setTime(2000);
        expect(yield* tokens.verify(created.plaintext)).not.toBeNull();
        expect(
          yield* sql.query("SELECT last_used_at FROM mcp_tokens WHERE id = ?", [created.token.id]),
        ).toEqual([{ last_used_at: 2500 }]);

        // Claiming the account for purge immediately blocks MCP verification before revocation completes.
        yield* enqueueAccountDeletion(sql, "user-1", 3000, 1500);
        yield* sql.execute(
          "UPDATE account_deletion_queue SET status = 'purging', claimed_at = 3000 WHERE user_id = 'user-1'",
        );
        expect(yield* tokens.verify(created.plaintext)).toBeNull();

        yield* TestClock.setTime(4000);
        yield* sql.execute("INSERT INTO users (id, created_at) VALUES ('user-2', 1)");
        // Another user cannot revoke user-1's token or emit an audit event.
        expect(yield* tokens.revoke("user-2", created.token.id)).toBeNull();
        expect(
          yield* sql.query("SELECT id FROM security_events WHERE kind = 'mcp_token_revoked'"),
        ).toEqual([]);

        const firstRevoke = yield* tokens.revoke("user-1", created.token.id);
        yield* TestClock.setTime(5000);
        const secondRevoke = yield* tokens.revoke("user-1", created.token.id);

        expect(firstRevoke?.revokedAt).toBe(4000);
        expect(secondRevoke?.revokedAt).toBe(4000);
        expect(
          yield* sql.query(
            "SELECT kind, detail FROM security_events WHERE user_id = 'user-1' AND kind = 'mcp_token_revoked'",
          ),
        ).toEqual([{ kind: "mcp_token_revoked", detail: created.token.id }]);
      }).pipe(Effect.scoped),
  );
});
