/**
 * The API and the MCP server on stores that can fail, for the tests of the
 * text of an internal error. The failures hold the texts that must stay in
 * the log.
 */
import type { InternalError } from "@leveret/contract/Errors";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import type { PlatformError } from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { sha256HexString } from "../../src/auth/crypto.ts";
import { makePasskeyAuthService } from "../../src/auth/service.ts";
import { type AccountsSql, AccountsStoreError } from "../../src/auth/store.ts";
import { orInternal } from "../../src/errors/internalError.ts";
import { type ApiBackend, makeApiRoutes } from "../../src/http/routes.ts";
import { makeTileBackend } from "../../src/maps/backend.ts";
import { makeRoutePackService } from "../../src/maps/routePack/service.ts";
import { TileArchiveError } from "../../src/maps/TileArchive.ts";
import { mcpRoutes } from "../../src/mcp/server.ts";
import { UserStoreError, type UserStoreSql } from "../../src/userStore/schema.ts";
import { accountBackendParts, insertPasskey, makeAccountsSql, openAccountsDb } from "./accounts.ts";
import type { TestPasskey } from "./passkey.ts";
import { recordingUpload } from "./runs.ts";
import { DAY_MS, START_MS } from "./sessions.ts";
import { makeSqliteBackend, openMemoryStore } from "./userStore.ts";

/** The store that fails. `D1` keeps the read of the session, so the request gets past its check. */
export type Outage = "D1" | "store" | "R2";

/** The internal text of each failure. No answer may hold it, and the log must hold it. */
export const CAUSES: Readonly<Record<Outage, string>> = {
  D1: "D1_ERROR: no such column: secret_column: SQLITE_ERROR",
  store: "SqlStorageError: near secret_word in SELECT secret_column FROM runs",
  R2: "R2Error: get: internal error 10001 in secret-bucket",
};

/** The credentials of the test session and of its MCP token. No log line may hold them. */
export const SESSION_TOKEN = "session-credential-7f3a";

/** The start of the stored run `run-1`. */
export const RUN_START_MS = START_MS - DAY_MS;

interface OutageRequest {
  readonly method?: string;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface OutageApi {
  /** Stores a passkey of the test user. */
  readonly addPasskey: (passkey: TestPasskey) => Effect.Effect<void>;
  /** Lets one store fail, or no store with `null`. */
  readonly fail: (outage: Outage | null) => void;
  /** Sends a request with the session of the test user, or with the headers of `init`. */
  readonly request: (path: string, init?: OutageRequest) => Effect.Effect<Response>;
  /** Takes the log lines since the last call, as JSON text. */
  readonly takeLogs: () => ReadonlyArray<string>;
}

const isSessionRead = (sql: string): boolean => Str.includes("AS deletion_queued")(sql);

/** Opens the API with one user, a full session with a recent passkey check, and the run `run-1`. */
export const openOutageApi = (
  change: (backend: ApiBackend) => ApiBackend = (backend) => backend,
): Effect.Effect<OutageApi, PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const clock = yield* Clock.Clock;
    const state: { outage: Outage | null } = { outage: null };
    const orFail = <A, E, R, F>(
      outage: Outage,
      error: () => F,
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | F, R> =>
      Effect.suspend((): Effect.Effect<A, E | F, R> =>
        state.outage === outage ? Effect.fail(error()) : effect,
      );
    const d1Error = () => new AccountsStoreError({ operation: "d1.query", message: CAUSES.D1 });
    const r2Error = () => new TileArchiveError({ message: CAUSES.R2 });

    const accounts = makeAccountsSql(yield* openAccountsDb);
    const accountsSql: AccountsSql = {
      query: (sql, params) =>
        isSessionRead(sql)
          ? accounts.query(sql, params)
          : orFail("D1", d1Error, accounts.query(sql, params)),
      execute: (sql, params) => orFail("D1", d1Error, accounts.execute(sql, params)),
      batch: (statements) => orFail("D1", d1Error, accounts.batch(statements)),
    };
    const store = yield* openMemoryStore;
    const userSql: UserStoreSql = {
      ...store,
      exec: (query, params) =>
        orFail(
          "store",
          () => new UserStoreError({ operation: "sql.exec", message: CAUSES.store }),
          store.exec(query, params),
        ),
    };
    const parts = makeSqliteBackend(userSql, undefined, accountBackendParts(accountsSql));
    const r2 = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, InternalError> =>
      orInternal("runSamples")(orFail("R2", r2Error, effect));
    const tiles = orFail("R2", r2Error, Effect.succeed(null));
    const backend = change({
      ...parts,
      auth: makePasskeyAuthService(
        accountsSql,
        {
          rpId: "localhost",
          rpName: "Leveret",
          origins: ["http://localhost"],
          secureCookie: false,
        },
        (work) => work,
      ),
      tiles: makeTileBackend(
        { head: () => tiles, get: () => tiles },
        { archiveKey: "planet.pmtiles", tilesUrl: null },
      ),
      routePack: makeRoutePackService(
        { head: () => tiles, get: () => tiles },
        { archiveKey: "planet.pmtiles", tilesUrl: null },
      ),
      getRunObject: (key) => r2(parts.getRunObject(key)),
      putRunObjectCreateOnly: (key, bytes, type) =>
        r2(parts.putRunObjectCreateOnly(key, bytes, type)),
      deleteRunObject: (key) => r2(parts.deleteRunObject(key)),
      listRunObjectSizes: (userId) => r2(parts.listRunObjectSizes(userId)),
    });

    yield* accounts
      .batch([
        { sql: "INSERT INTO users (id, created_at) VALUES ('user-1', 1)" },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES ('device-1', 'user-1', 'Web', 'web', 1)",
        },
        {
          sql: `INSERT INTO sessions
                  (token_hash, user_id, device_id, scope, created_at, expires_at, passkey_checked_at)
                VALUES (?, 'user-1', 'device-1', 'full', ?, ?, ?)`,
          params: [
            yield* Effect.orDie(sha256HexString(SESSION_TOKEN)),
            START_MS,
            START_MS + 30 * DAY_MS,
            START_MS,
          ],
        },
      ])
      .pipe(Effect.orDie);

    const logs: Array<string> = [];
    const collect = Logger.map(Logger.formatJson, (line) => {
      logs.push(line);
    });
    const app = HttpRouter.toWebHandler(
      Layer.mergeAll(makeApiRoutes(backend), mcpRoutes(backend)).pipe(
        Layer.provide(HttpServer.layerServices),
        // The stream of an answer runs after the middleware, with the services of the app.
        Layer.provideMerge(
          Layer.mergeAll(Logger.layer([collect]), Layer.succeed(Clock.Clock, clock)),
        ),
      ),
      {
        disableLogger: true,
        middleware: (effect) => Effect.provideService(effect, Clock.Clock, clock),
      },
    );
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
    const request = (
      path: string,
      { headers, ...init }: OutageRequest = {},
    ): Effect.Effect<Response> =>
      Effect.promise(() =>
        app.handler(
          new Request(`http://localhost${path}`, {
            ...init,
            headers: {
              authorization: `Bearer ${SESSION_TOKEN}`,
              "content-type": "application/json",
              ...headers,
            },
          }),
        ),
      );
    return {
      addPasskey: (passkey) => insertPasskey(accounts, passkey),
      fail: (outage) => {
        state.outage = outage;
      },
      request,
      takeLogs: () => logs.splice(0),
    };
  });

/** The body of an upload of the recording `runId`, as JSON text. */
export const recordingBody = (runId: string): Effect.Effect<string> =>
  Effect.map(
    recordingUpload(runId, "prepared-1", RUN_START_MS),
    ({ recordingBase64, sha256 }) =>
      `{"recordingBase64":"${recordingBase64}","sha256":"${sha256}"}`,
  );
