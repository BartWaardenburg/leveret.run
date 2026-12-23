/**
 * The limits for a caller without a session: the requests of one address, and
 * the rows that stay in the accounts database.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { AccountsStoreError, pruneExpiredRows } from "../src/auth/store.ts";
import { openSessionApi, START_MS, type SessionApi } from "./support/sessions.ts";

const MINUTE_MS = 60 * 1000;

const post = (address: string, body = "{}"): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": address },
  body,
});

const statusOf = (api: SessionApi, path: string, init: RequestInit): Effect.Effect<number> =>
  Effect.map(api.request(path, init), ({ status }) => status);

const countOf = (api: SessionApi, table: string): Effect.Effect<unknown> =>
  api.sql.query(`SELECT COUNT(*) AS n FROM ${table}`).pipe(
    Effect.map(([row]) => row?.["n"]),
    Effect.orDie,
  );

const LOGIN = "/auth/passkey/login/options";

describe("the sign-in requests of one address", () => {
  it.effect("stop after 100 in 10 minutes, for that address only", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const statuses = yield* Effect.forEach(Arr.range(1, 100), () =>
        statusOf(api, LOGIN, post("203.0.113.9")),
      );
      expect(Arr.dedupe(statuses)).toStrictEqual([200]);
      const answer = '{"challengeId":"c","response":{}}';
      for (const [path, body] of [
        [LOGIN, "{}"],
        ["/auth/passkey/login/verify", answer],
        ["/auth/passkey/register/options", "{}"],
        ["/auth/passkey/register/verify", answer],
      ] as const) {
        const response = yield* api.request(path, post("203.0.113.9", body));
        expect(response.status).toBe(429);
        expect(yield* Effect.promise(() => response.text())).toContain("TooManyRequestsError");
      }
      expect(yield* countOf(api, "webauthn_challenges")).toBe(100);
      expect(yield* statusOf(api, LOGIN, post("203.0.113.10"))).toBe(200);
      yield* TestClock.setTime(START_MS + 10 * MINUTE_MS);
      expect(yield* statusOf(api, LOGIN, post("203.0.113.9"))).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("count for a whole IPv6 network, because one connection has all its addresses", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const code = (address: string) => statusOf(api, "/auth/watch/code", post(address));
      const statuses = yield* Effect.forEach(Arr.range(1, 10), (index) =>
        code(`2001:db8:0:7::${index}`),
      );
      expect(Arr.dedupe(statuses)).toStrictEqual([200]);
      expect(yield* code("2001:DB8::7:1:2:3:4")).toBe(429);
      expect(yield* code("2001:db8:0:8::1")).toBe(200);
    }).pipe(Effect.scoped),
  );
});

describe("the rows of a caller without a session", () => {
  it.effect("go when their time is over, and the others stay", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.request(LOGIN, post("203.0.113.9"));
      yield* api.request("/auth/watch/code", post("203.0.113.9"));
      yield* pruneExpiredRows(api.sql, START_MS + 4 * MINUTE_MS);
      expect(yield* countOf(api, "webauthn_challenges")).toBe(1);
      expect(yield* countOf(api, "watch_link_codes")).toBe(1);
      expect(yield* countOf(api, "rate_limits")).toBe(2);
      yield* pruneExpiredRows(api.sql, START_MS + 60 * MINUTE_MS);
      expect(yield* countOf(api, "webauthn_challenges")).toBe(0);
      expect(yield* countOf(api, "watch_link_codes")).toBe(0);
      expect(yield* countOf(api, "rate_limits")).toBe(0);
    }).pipe(Effect.scoped),
  );
});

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
