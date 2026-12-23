import { describe, expect, it } from "@effect/vitest";
import { SESSION_COOKIE_NAME } from "@leveret/contract/Auth";
import * as Effect from "effect/Effect";
import { AccountsStoreError } from "../src/auth/store.ts";
import { DAY_MS, openSessionApi, START_MS, withBearer, withCookie } from "./support/sessions.ts";

const withBoth = (cookie: string, bearer: string): RequestInit => ({
  headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, authorization: `Bearer ${bearer}` },
});

/** The API with the live session `live` and the ended session `dead`. The next `failures` queries fail. */
const openApi = Effect.gen(function* () {
  const database = { failures: 0 };
  const api = yield* openSessionApi({
    sql: (sql) => ({
      ...sql,
      query: (...args) =>
        Effect.suspend(() => {
          if (database.failures === 0) {
            return sql.query(...args);
          }
          database.failures -= 1;
          return Effect.fail(new AccountsStoreError({ operation: "query", message: "D1 is down" }));
        }),
    }),
  });
  yield* api.addSession("live", "full", START_MS + DAY_MS);
  yield* api.addSession("dead", "full", START_MS - 1);
  return { api, database };
});

describe("the session check", () => {
  it.effect.each<readonly [string, RequestInit]>([
    ["the session cookie", withCookie("live")],
    ["a bearer token", withBearer("live")],
    ["a cookie and a bearer token", withBoth("live", "live")],
    ["a cookie and a dead bearer token", withBoth("live", "dead")],
    ["a dead cookie and a bearer token", withBoth("dead", "live")],
  ])("answers 500 while the database is down for a request with %s", ([, credentials]) =>
    Effect.gen(function* () {
      const { api, database } = yield* openApi;
      database.failures = Number.POSITIVE_INFINITY;
      for (const [method, path] of [
        ["GET", "/auth/session"],
        ["GET", "/runs"],
        ["POST", "/auth/logout"],
      ] as const) {
        const answer = yield* api.request(path, { ...credentials, method });
        expect(answer.status, path).toBe(500);
        expect(yield* Effect.promise(() => answer.json()), path).toStrictEqual({
          _tag: "@leveret/contract/InternalError",
          message: "Something went wrong in Leveret. Try again later.",
        });
        expect(answer.headers.getSetCookie(), path).toStrictEqual([]);
      }
      database.failures = 0;
      expect((yield* api.request("/auth/session", withCookie("live"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("answers 500 when only the check of the cookie fails", () =>
    Effect.gen(function* () {
      const { api, database } = yield* openApi;
      for (const bearer of ["dead", "live"]) {
        database.failures = 1;
        const answer = yield* api.request("/auth/session", withBoth("live", bearer));
        expect(answer.status, bearer).toBe(500);
      }
    }).pipe(Effect.scoped),
  );

  it.effect.each<readonly [string, RequestInit, number]>([
    ["a live cookie", withCookie("live"), 200],
    ["a live bearer token", withBearer("live"), 200],
    ["a dead cookie and a live bearer token", withBoth("dead", "live"), 200],
    ["a live cookie and a dead bearer token", withBoth("live", "dead"), 200],
    ["a dead cookie", withCookie("dead"), 401],
    ["a dead bearer token", withBearer("dead"), 401],
    ["a dead cookie and a dead bearer token", withBoth("dead", "dead"), 401],
    ["no credential", {}, 401],
  ])("answers a request with %s", ([, credentials, status]) =>
    Effect.gen(function* () {
      const { api } = yield* openApi;
      expect((yield* api.request("/auth/session", credentials)).status).toBe(status);
    }).pipe(Effect.scoped),
  );

  it.effect("answers 401 without a credential while the database is down", () =>
    Effect.gen(function* () {
      const { api, database } = yield* openApi;
      database.failures = Number.POSITIVE_INFINITY;
      expect((yield* api.request("/auth/session")).status).toBe(401);
    }).pipe(Effect.scoped),
  );
});
