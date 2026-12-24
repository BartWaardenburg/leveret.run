/**
 * The API on a real accounts database and the test clock, for the tests of the
 * life of a session.
 */
import { SESSION_COOKIE_NAME, type SessionScope } from "@leveret/contract/Auth";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import type { PlatformError } from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { DatabaseSync } from "node:sqlite";
import { sha256HexString } from "../../src/auth/crypto.ts";
import { makePasskeyAuthService, type PasskeyAuthService } from "../../src/auth/service.ts";
import type { AccountsSql } from "../../src/auth/store.ts";
import { API_ROUTER_CONFIG } from "../../src/http/router.ts";
import { type ApiBackend, makeApiRoutes } from "../../src/http/routes.ts";
import type { UserStoreSql } from "../../src/userStore/schema.ts";
import type { TestPasskey } from "./passkey.ts";
import { accountBackendParts, insertPasskey, makeAccountsSql, openAccountsDb } from "./accounts.ts";
import { makeMemorySql, makeSqliteBackend } from "./userStore.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The time of the sign-in in the tests. The accounts database also compares the
 * end of a session with its own clock, so the test clock runs in its future.
 */
export const START_MS = Date.UTC(2100, 0, 1);

const WEBAUTHN_CONFIG = {
  rpId: "localhost",
  rpName: "Leveret",
  origins: ["http://localhost"],
};

/** The stored state of one session. */
interface StoredEnd {
  readonly expiresAt: unknown;
  readonly revokedAt: unknown;
}

interface SessionApiOptions {
  /** Changes the database of the auth service, for example to make a write fail. */
  readonly sql?: (sql: AccountsSql) => AccountsSql;
  readonly auth?: (auth: PasskeyAuthService) => PasskeyAuthService;
  /** Changes the backend, for example to run a request between two steps of another one. */
  readonly backend?: (backend: ApiBackend) => ApiBackend;
  /** `true` as in production. The default is `false`, as for a local origin. */
  readonly secureCookie?: boolean;
}

/** The parts of a stored session that most tests leave out. */
interface SessionParts {
  /** The user of the session. The default is `user-1`. */
  readonly userId?: string;
  /** The time of the last passkey check. The default is a session without one. */
  readonly passkeyCheckedAt?: number;
}

export interface SessionApi {
  readonly sql: AccountsSql;
  /** The store that each user of the test shares. */
  readonly userSql: UserStoreSql;
  readonly auth: PasskeyAuthService;
  /** Stores a session that starts now and ends at `expiresAt`. */
  readonly addSession: (
    token: string,
    scope: SessionScope,
    expiresAt: number,
    parts?: SessionParts,
  ) => Effect.Effect<void>;
  /** Stores a passkey of a user, and the user when it is new. The default is `user-1`. */
  readonly addPasskey: (passkey: TestPasskey, userId?: string) => Effect.Effect<void>;
  /** The time of the last passkey check of a session. */
  readonly checkedAt: (token: string) => Effect.Effect<unknown>;
  readonly stored: (token: string) => Effect.Effect<StoredEnd>;
  readonly request: (path: string, init?: RequestInit) => Effect.Effect<Response>;
  /** Runs the work that no answer waited for, in the order of the requests. */
  readonly runBackground: Effect.Effect<void>;
  /** Runs that work in the opposite order. */
  readonly runBackgroundReversed: Effect.Effect<void>;
  readonly backgroundSize: () => number;
}

export const withCookie = (token: string): RequestInit => ({
  headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
});

export const withBearer = (token: string): RequestInit => ({
  headers: { authorization: `Bearer ${token}` },
});

/** Opens the API with one user. The background work of a request waits for `runBackground`. */
export const openSessionApi = (
  options: SessionApiOptions = {},
): Effect.Effect<SessionApi, PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const clock = yield* Clock.Clock;
    const userDb = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (opened) => Effect.sync(() => opened.close()),
    );
    const sql = makeAccountsSql(yield* openAccountsDb);
    yield* Effect.orDie(sql.execute("INSERT INTO users (id, created_at) VALUES ('user-1', 1)"));

    const background: Array<Effect.Effect<void>> = [];
    const service = makePasskeyAuthService(
      options.sql?.(sql) ?? sql,
      { ...WEBAUTHN_CONFIG, secureCookie: options.secureCookie ?? false },
      (work) =>
        Effect.sync(() => {
          background.push(work);
        }),
    );
    const auth = options.auth?.(service) ?? service;
    const userSql = makeMemorySql(userDb);
    const backend: ApiBackend = {
      ...makeSqliteBackend(userSql, undefined, accountBackendParts(sql)),
      auth,
    };
    const app = HttpRouter.toWebHandler(
      makeApiRoutes(options.backend?.(backend) ?? backend).pipe(
        Layer.provide(HttpServer.layerServices),
      ),
      {
        disableLogger: true,
        routerConfig: API_ROUTER_CONFIG,
        middleware: Effect.provideService(Clock.Clock, clock),
      },
    );
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

    return {
      sql,
      userSql,
      auth,
      addSession: (token, scope, expiresAt, parts = {}) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const tokenHash = yield* sha256HexString(token);
          yield* sql.batch([
            {
              sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, 'web', ?)",
              params: [`${token}-device`, parts.userId ?? "user-1", token, nowMs],
            },
            {
              sql: "INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, passkey_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
              params: [
                tokenHash,
                parts.userId ?? "user-1",
                `${token}-device`,
                scope,
                nowMs,
                expiresAt,
                parts.passkeyCheckedAt ?? null,
              ],
            },
          ]);
        }).pipe(Effect.orDie),
      addPasskey: (passkey, userId) => insertPasskey(sql, passkey, userId),
      checkedAt: (token) =>
        Effect.gen(function* () {
          const [row] = yield* sql.query(
            "SELECT passkey_checked_at FROM sessions WHERE token_hash = ?",
            [yield* sha256HexString(token)],
          );
          return row?.["passkey_checked_at"];
        }).pipe(Effect.orDie),
      stored: (token) =>
        Effect.gen(function* () {
          const [row] = yield* sql.query(
            "SELECT expires_at, revoked_at FROM sessions WHERE token_hash = ?",
            [yield* sha256HexString(token)],
          );
          return { expiresAt: row?.["expires_at"], revokedAt: row?.["revoked_at"] };
        }).pipe(Effect.orDie),
      request: (path, init = {}) =>
        Effect.promise(() => app.handler(new Request(`http://localhost${path}`, init))),
      runBackground: Effect.suspend(() => Effect.all(background.splice(0), { discard: true })),
      runBackgroundReversed: Effect.suspend(() =>
        Effect.all(Arr.reverse(background.splice(0)), { discard: true }),
      ),
      backgroundSize: () => background.length,
    };
  });
