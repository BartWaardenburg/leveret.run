/** What a caller without a session can write in the accounts database. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AccountsStoreError } from "../src/auth/store.ts";
import { openSessionApi, type SessionApi } from "./support/sessions.ts";


const countOf = (api: SessionApi, table: string): Effect.Effect<unknown> =>
  api.sql.query(`SELECT COUNT(*) AS n FROM ${table}`).pipe(
    Effect.map(([row]) => row?.["n"]),
    Effect.orDie,
  );

describe("the claim of a watch code", () => {
  it.effect("gives the watch no token when the session cannot be stored", () =>
    Effect.gen(function* () {
      const failing = { now: false };
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          batch: (statements) =>
            failing.now
              ? Effect.fail(new AccountsStoreError({ operation: "batch", message: "D1 is down." }))
              : sql.batch(statements),
        }),
      });
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const claim = api.auth.claimWatchCode({ userId: "user-1", code, deviceLabel: undefined });
      failing.now = true;
      expect((yield* Effect.result(claim))._tag).toBe("Failure");
      expect(yield* api.auth.pollWatchCode({ code, pollSecret })).toStrictEqual({
        status: "pending",
      });
      failing.now = false;
      expect((yield* claim).deviceLabel).toBe("Watch");
      expect((yield* Effect.result(claim))._tag).toBe("Failure");
      expect((yield* api.auth.pollWatchCode({ code, pollSecret })).status).toBe("claimed");
      expect(yield* countOf(api, "sessions")).toBe(1);
      expect(yield* countOf(api, "devices")).toBe(1);
    }).pipe(Effect.scoped),
  );
});
