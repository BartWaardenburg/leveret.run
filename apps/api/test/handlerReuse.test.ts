/**
 * Verifies that one compiled HTTP router handler can serve multiple requests
 * from different users without leaking request context or user state,
 * including concurrent requests, tile reads, background work, and streamed bodies.
 */
import { SESSION_COOKIE_NAME } from "@leveret/contract/Auth";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { DatabaseSync } from "node:sqlite";
import { sha256HexString } from "../src/auth/crypto.ts";
import { makePasskeyAuthService } from "../src/auth/service.ts";
import type { AccountsSql } from "../src/auth/store.ts";
import { API_ROUTER_CONFIG } from "../src/http/router.ts";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
import { tileRoutes } from "../src/http/tileRoutes.ts";
import { makeTileBackend, type MapTilesStore } from "../src/maps/backend.ts";
import { mcpRoutes } from "../src/mcp/server.ts";
import { accountBackendParts, makeAccountsSql, openAccountsDb } from "./support/accounts.ts";
import { FIXTURE_TILES, pmtilesFixture } from "./support/pmtilesFixture.ts";
import { DAY_MS, START_MS } from "./support/sessions.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";

const CurrentRequestId = Context.Reference<string | null>("@leveret/test/CurrentRequestId", {
  defaultValue: () => null,
});

const WEBAUTHN_CONFIG = {
  rpId: "localhost",
  rpName: "Leveret",
  origins: ["http://localhost"],
  secureCookie: false,
};

const requireRequestId: Effect.Effect<string> = CurrentRequestId.pipe(
  Effect.filterOrElse(
    (requestId): requestId is string => requestId !== null,
    () => Effect.die("Missing request context."),
  ),
);

const withStreamRequestId = (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
): HttpServerResponse.HttpServerResponse =>
  response.body._tag === "Stream"
    ? HttpServerResponse.setBody(
        response,
        HttpBody.stream(
          Stream.provideService(response.body.stream, CurrentRequestId, requestId),
          response.body.contentType,
          response.body.contentLength,
        ),
      )
    : response;

const wrapAccountsSql = (sql: AccountsSql, onCall: (requestId: string) => void): AccountsSql => {
  const withRequestId = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.flatMap(requireRequestId, (requestId) => {
      onCall(requestId);
      return effect;
    });
  return {
    query: (statement, params) => withRequestId(sql.query(statement, params)),
    execute: (statement, params) => withRequestId(sql.execute(statement, params)),
    batch: (statements) => withRequestId(sql.batch(statements)),
  };
};

describe("reused API HTTP handler", () => {
  it.effect("isolates sequential, concurrent, tile, background, and streamed requests", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const rawSql = makeAccountsSql(yield* openAccountsDb);
      const dbA = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const dbB = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const backendA = makeSqliteBackend(makeMemorySql(dbA));
      const backendB = makeSqliteBackend(makeMemorySql(dbB));
      const storeFor = (userId: string): ApiBackend => (userId === "user-a" ? backendA : backendB);

      yield* Effect.orDie(
        rawSql.batch([
          { sql: "INSERT INTO users (id, created_at) VALUES ('user-a', 1)" },
          { sql: "INSERT INTO users (id, created_at) VALUES ('user-b', 1)" },
        ]),
      );

      const addSession = (
        userId: string,
        token: string,
        expiresAt: number,
        passkeyCheckedAt: number | null = null,
      ) =>
        Effect.gen(function* () {
          const hash = yield* sha256HexString(token);
          yield* rawSql.batch([
            {
              sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, 'web', ?)",
              params: [`${token}-device`, userId, token, START_MS],
            },
            {
              sql: `INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, passkey_checked_at)
                    VALUES (?, ?, ?, 'full', ?, ?, ?)`,
              params: [hash, userId, `${token}-device`, START_MS, expiresAt, passkeyCheckedAt],
            },
          ]);
        }).pipe(Effect.orDie);

      const fullEnd = START_MS + 30 * DAY_MS;
      yield* addSession("user-a", "token-a", fullEnd, START_MS);
      yield* addSession("user-b", "token-b", fullEnd, START_MS);

      // Give each user distinct settings so any cross-user leak fails the assertions.
      yield* Effect.orDie(backendA.updateSettings("user-a", { distanceUnit: "km" }, null));
      yield* Effect.orDie(backendB.updateSettings("user-b", { distanceUnit: "mi" }, null));

      const sqlRequests: Array<string> = [];
      const settingsCalls: Array<readonly [string, string]> = [];
      const tileRequests: Array<string> = [];
      const objectRequests: Array<string> = [];
      const backgroundTasks: Array<Effect.Effect<void>> = [];

      // Force the two concurrent settings requests to overlap inside the handler.
      const enteredA = yield* Deferred.make<void>();
      const enteredB = yield* Deferred.make<void>();

      const accountsSql = wrapAccountsSql(rawSql, (requestId) => {
        sqlRequests.push(requestId);
      });

      const archiveKey = "handler-reuse-test.pmtiles";
      const archiveBytes = pmtilesFixture();
      const mapTilesStore: MapTilesStore = {
        head: (key) =>
          Effect.flatMap(requireRequestId, (requestId) => {
            tileRequests.push(requestId);
            return Effect.succeed(key === archiveKey ? { etag: "reuse-v1" } : null);
          }),
        get: (key, range) =>
          Effect.flatMap(requireRequestId, (requestId) => {
            tileRequests.push(requestId);
            if (key !== archiveKey) {
              return Effect.succeed(null);
            }
            const bytes =
              range === null
                ? archiveBytes
                : archiveBytes.slice(range.offset, range.offset + range.length);
            return Effect.succeed({ bytes, etag: "reuse-v1" });
          }),
      };

      const runObjectKey = "user-a/runs/run-1/original.fit";
      const sampleObjectKey = "user-a/runs/run-1/samples.lvrc";
      const runObjectBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const sampleObjectBytes = new Uint8Array([9, 10, 11, 12]);

      const auth = makePasskeyAuthService(accountsSql, WEBAUTHN_CONFIG, (work) =>
        Effect.flatMap(requireRequestId, (requestId) =>
          Effect.sync(() => {
            backgroundTasks.push(Effect.provideService(work, CurrentRequestId, requestId));
          }),
        ),
      );

      const backend: ApiBackend = {
        ...backendA,
        ...accountBackendParts(accountsSql),
        auth,
        tiles: makeTileBackend(mapTilesStore, { archiveKey, tilesUrl: null }),
        getSettings: (userId) =>
          Effect.gen(function* () {
            const requestId = yield* requireRequestId;
            settingsCalls.push([userId, requestId]);
            if (requestId === "req-a-2") {
              yield* Deferred.succeed(enteredA, undefined);
              yield* Deferred.await(enteredB);
            } else if (requestId === "req-b-2") {
              yield* Deferred.succeed(enteredB, undefined);
              yield* Deferred.await(enteredA);
            }
            return yield* storeFor(userId).getSettings(userId);
          }),
        listRunObjects: (userId) =>
          Effect.map(requireRequestId, () =>
            userId === "user-a"
              ? [
                  {
                    runId: "run-1",
                    startedAt: START_MS,
                    originalObjectKey: runObjectKey,
                    originalSha256: Str.repeat(64)("a"),
                    originalBytes: runObjectBytes.byteLength,
                    sampleObjectKey,
                    sampleSha256: Str.repeat(64)("b"),
                    sampleBytes: sampleObjectBytes.byteLength,
                  },
                ]
              : [],
          ),
        listRunObjectSizes: (userId) =>
          Effect.map(requireRequestId, () =>
            userId === "user-a"
              ? new Map<string, number>([
                  [runObjectKey, runObjectBytes.byteLength],
                  [sampleObjectKey, sampleObjectBytes.byteLength],
                ])
              : new Map<string, number>(),
          ),
        getRunObject: (key) =>
          Effect.map(requireRequestId, (requestId) => {
            objectRequests.push(requestId);
            if (key === runObjectKey) {
              return runObjectBytes;
            }
            if (key === sampleObjectKey) {
              return sampleObjectBytes;
            }
            return null;
          }),
      };

      const routes = Layer.mergeAll(
        makeApiRoutes(backend),
        mcpRoutes(backend),
        tileRoutes(backend.tiles),
      );

      // Build the router handler once and reuse it for all requests below.
      const httpHandler = yield* routes.pipe(
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
        Effect.provideService(HttpRouter.RouterConfig, API_ROUTER_CONFIG),
      );

      // Mirror Alchemy: `httpHandler` runs with the request context, and `toWeb` runs outside it.
      const dispatch = (
        requestId: string,
        path: string,
        cookieToken?: string,
      ): Effect.Effect<Response> => {
        const headers: Record<string, string> =
          cookieToken === undefined ? {} : { cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` };
        const serverRequest = HttpServerRequest.fromWeb(
          new Request(`http://localhost${path}`, { headers }),
        );
        return httpHandler.pipe(
          Effect.provideService(CurrentRequestId, requestId),
          Effect.map((response) => withStreamRequestId(response, requestId)),
          Effect.provideService(HttpServerRequest.HttpServerRequest, serverRequest),
          Effect.scoped,
          Effect.orDie,
          Effect.map((response) => HttpServerResponse.toWeb(response)),
        );
      };

      // Sequential requests from two different users.
      const sessionA = yield* dispatch("req-a-1", "/auth/session", "token-a");
      const sessionB = yield* dispatch("req-b-1", "/auth/session", "token-b");
      expect(sessionA.status).toBe(200);
      expect(sessionB.status).toBe(200);
      expect(yield* Effect.promise(() => sessionA.json())).toMatchObject({ userId: "user-a" });
      expect(yield* Effect.promise(() => sessionB.json())).toMatchObject({ userId: "user-b" });

      // Overlapping concurrent requests from two different users.
      const [settingsA, settingsB] = yield* Effect.all(
        [dispatch("req-a-2", "/settings", "token-a"), dispatch("req-b-2", "/settings", "token-b")],
        { concurrency: "unbounded" },
      );
      expect(settingsA.status).toBe(200);
      expect(settingsB.status).toBe(200);
      expect(yield* Effect.promise(() => settingsA.json())).toMatchObject({
        settings: { distanceUnit: "km" },
      });
      expect(yield* Effect.promise(() => settingsB.json())).toMatchObject({
        settings: { distanceUnit: "mi" },
      });
      expect(settingsCalls).toContainEqual(["user-a", "req-a-2"]);
      expect(settingsCalls).toContainEqual(["user-b", "req-b-2"]);

      // Streamed response pulled after dispatch returns keeps its originating request context.
      const exportResponse = yield* dispatch(
        "req-a-export",
        "/account/export/files?archive=0",
        "token-a",
      );
      expect(exportResponse.status).toBe(200);
      const exportBytes = new Uint8Array(yield* Effect.promise(() => exportResponse.arrayBuffer()));
      expect(exportBytes.byteLength).toBeGreaterThan(0);
      expect(objectRequests).toStrictEqual(["req-a-export", "req-a-export"]);

      // Tile read through TileArchive's runPromiseWith preserves the calling request context.
      const tile = FIXTURE_TILES[0];
      expect(tile).toBeDefined();
      const tileResponse = yield* dispatch(
        "req-tile-1",
        `/tiles/${tile!.z}/${tile!.x}/${tile!.y}.mvt`,
      );
      expect(tileResponse.status).toBe(200);
      expect(tileRequests).toContain("req-tile-1");

      // Advance clock so session extension schedules background work, then verify context isolation.
      yield* TestClock.setTime(START_MS + 10 * DAY_MS);
      const extendA = yield* dispatch("req-a-extend", "/auth/session", "token-a");
      const extendB = yield* dispatch("req-b-extend", "/auth/session", "token-b");
      expect(extendA.status).toBe(200);
      expect(extendB.status).toBe(200);
      expect(backgroundTasks.length).toBe(2);

      sqlRequests.length = 0;
      for (const task of backgroundTasks) {
        yield* task;
      }
      expect(sqlRequests).toStrictEqual(["req-a-extend", "req-b-extend"]);
    }).pipe(Effect.scoped, Effect.provide(HttpServer.layerServices)),
  );
});
