/**
 * Verifies that `x-leveret-user` is enforced by the API middleware on both
 * protected and public routes without duplicating session lookups.
 */
import { PAGE_USER_HEADER, SESSION_COOKIE_NAME } from "@leveret/contract/Auth";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { AccountsStoreError } from "../src/auth/store.ts";
import { DAY_MS, openSessionApi, START_MS, withCookie } from "./support/sessions.ts";

const withPageUser = (pageUser: string, cookieToken?: string): RequestInit => ({
  headers: {
    [PAGE_USER_HEADER]: pageUser,
    ...(cookieToken === undefined ? {} : { cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` }),
  },
});

describe("API page-user header enforcement", () => {
  it.effect(
    "allows matching page user with one session lookup on protected and public routes",
    () =>
      Effect.gen(function* () {
        let sessionQueries = 0;
        const api = yield* openSessionApi({
          sql: (sql) => ({
            ...sql,
            query: (statement, params) => {
              if (Str.includes("FROM sessions")(statement)) {
                sessionQueries += 1;
              }
              return sql.query(statement, params);
            },
          }),
        });
        yield* api.addSession("live", "full", START_MS + DAY_MS, { userId: "user-1" });

        sessionQueries = 0;
        const settings = yield* api.request("/settings", withPageUser("user-1", "live"));
        expect(settings.status).toBe(200);
        expect(sessionQueries).toBe(1);

        sessionQueries = 0;
        const manifest = yield* api.request("/map/manifest", withPageUser("user-1", "live"));
        expect(manifest.status).toBe(200);
        expect(sessionQueries).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect("rejects missing session without running handlers or querying D1", () =>
    Effect.gen(function* () {
      let sessionQueries = 0;
      let handlerCalled = false;
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          query: (statement, params) => {
            if (Str.includes("FROM sessions")(statement)) {
              sessionQueries += 1;
            }
            return sql.query(statement, params);
          },
        }),
        backend: (backend) => ({
          ...backend,
          getSettings: (userId) => {
            handlerCalled = true;
            return backend.getSettings(userId);
          },
        }),
      });
      yield* api.addSession("live", "full", START_MS + DAY_MS, { userId: "user-1" });

      for (const path of ["/settings", "/map/manifest"] as const) {
        sessionQueries = 0;
        const missing = yield* api.request(path, withPageUser("user-1"));
        expect(missing.status, path).toBe(401);
        expect(sessionQueries, path).toBe(0);

        const bearerOnly = yield* api.request(path, {
          headers: {
            [PAGE_USER_HEADER]: "user-1",
            authorization: "Bearer live",
          },
        });
        expect(bearerOnly.status, `${path} bearer-only`).toBe(401);
        expect(sessionQueries, `${path} bearer-only`).toBe(0);
      }
      expect(handlerCalled).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("rejects expired session on protected and public routes without running handlers", () =>
    Effect.gen(function* () {
      let handlerCalled = false;
      const api = yield* openSessionApi({
        backend: (backend) => ({
          ...backend,
          getSettings: (userId) => {
            handlerCalled = true;
            return backend.getSettings(userId);
          },
        }),
      });
      const expiresAt = START_MS + DAY_MS;
      yield* api.addSession("expiring", "full", expiresAt, { userId: "user-1" });

      yield* TestClock.setTime(expiresAt);

      for (const path of ["/settings", "/map/manifest"] as const) {
        const response = yield* api.request(path, withPageUser("user-1", "expiring"));
        expect(response.status, path).toBe(401);
      }
      expect(handlerCalled).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("rejects revoked and watch-scoped sessions without running handlers", () =>
    Effect.gen(function* () {
      let handlerCalled = false;
      const api = yield* openSessionApi({
        backend: (backend) => ({
          ...backend,
          getSettings: (userId) => {
            handlerCalled = true;
            return backend.getSettings(userId);
          },
        }),
      });
      yield* api.addSession("revoked", "full", START_MS + DAY_MS, { userId: "user-1" });
      yield* api.addSession("watch", "watch", START_MS + DAY_MS, { userId: "user-1" });
      yield* Effect.orDie(
        api.sql.execute("UPDATE sessions SET revoked_at = ? WHERE device_id = ?", [
          START_MS,
          "revoked-device",
        ]),
      );

      for (const token of ["revoked", "watch"] as const) {
        for (const path of ["/settings", "/map/manifest"] as const) {
          const response = yield* api.request(path, withPageUser("user-1", token));
          expect(response.status, `${path} (${token})`).toBe(401);
        }
      }
      expect(handlerCalled).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("rejects wrong or empty page user even when a bearer of that user is present", () =>
    Effect.gen(function* () {
      let handlerCalled = false;
      const api = yield* openSessionApi({
        backend: (backend) => ({
          ...backend,
          getSettings: (userId) => {
            handlerCalled = true;
            return backend.getSettings(userId);
          },
        }),
      });
      yield* Effect.orDie(
        api.sql.execute("INSERT INTO users (id, created_at) VALUES ('user-2', 1)"),
      );
      yield* api.addSession("live-1", "full", START_MS + DAY_MS, { userId: "user-1" });
      yield* api.addSession("live-2", "full", START_MS + DAY_MS, { userId: "user-2" });

      for (const pageUser of ["user-2", ""] as const) {
        for (const path of ["/settings", "/map/manifest"] as const) {
          const response = yield* api.request(path, {
            headers: {
              [PAGE_USER_HEADER]: pageUser,
              cookie: `${SESSION_COOKIE_NAME}=live-1`,
              authorization: "Bearer live-2",
            },
          });
          expect(response.status, `${path} (${pageUser})`).toBe(401);
          expect(yield* Effect.promise(() => response.json())).toStrictEqual({
            _tag: "@leveret/contract/Unauthorized",
            message: "The session belongs to another user.",
          });
        }
      }
      expect(handlerCalled).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("returns 500 when the accounts database fails during page-user verification", () =>
    Effect.gen(function* () {
      let failDb = false;
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          query: (statement, params) =>
            failDb
              ? Effect.fail(new AccountsStoreError({ operation: "query", message: "D1 is down." }))
              : sql.query(statement, params),
        }),
      });
      yield* api.addSession("live", "full", START_MS + DAY_MS, { userId: "user-1" });

      failDb = true;
      for (const path of ["/settings", "/map/manifest"] as const) {
        const response = yield* api.request(path, withPageUser("user-1", "live"));
        expect(response.status, path).toBe(500);
        expect(yield* Effect.promise(() => response.json())).toStrictEqual({
          _tag: "@leveret/contract/InternalError",
          message: "Something went wrong in Leveret. Try again later.",
        });
      }
      failDb = false;
      expect((yield* api.request("/settings", withCookie("live"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );
});
