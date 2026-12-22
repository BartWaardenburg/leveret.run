import { LeveretApi } from "@leveret/contract/Api";
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import { PreparedRuns } from "@leveret/contract/PreparedRun";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type ApiBackend, apiRoutes, makeApiRoutes } from "../src/http/routes.ts";
import { noMapTiles } from "../src/maps/backend.ts";
import { makeRouteService } from "../src/routing/service.ts";
import { unusedAccountBackendParts } from "./support/accounts.ts";

const makeTestBackend = (
  verifySessionToken: ApiBackend["auth"]["verifySessionToken"],
  latestCpWatts: number | null = null,
): ApiBackend => ({
  ...unusedAccountBackendParts,
  tiles: noMapTiles,
  routing: makeRouteService({ valhalla: null }),
  auth: {
    secureCookie: false,
    beginRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    completeRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    beginLogin: Effect.fail(new InternalError({ message: "not implemented" })),
    completeLogin: () => Effect.fail(new InternalError({ message: "not implemented" })),
    verifySessionToken,
    logoutSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    createWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    claimWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    pollWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    listSessions: () => Effect.fail(new InternalError({ message: "not implemented" })),
    revokeSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    revokeNonCurrentSessionsForDeletion: () =>
      Effect.fail(new InternalError({ message: "not implemented" })),
  },
  putRunObjectCreateOnly: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getRunObject: () => Effect.fail(new InternalError({ message: "not implemented" })),
  deleteRunObject: () => Effect.fail(new InternalError({ message: "not implemented" })),
  recordRun: () => Effect.fail(new InternalError({ message: "not implemented" })),
  recordWatchRecording: () => Effect.fail(new InternalError({ message: "not implemented" })),
  listRuns: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getRun: () => Effect.fail(new InternalError({ message: "not implemented" })),
  updateRun: () => Effect.fail(new InternalError({ message: "not implemented" })),
  deleteRun: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getFitnessReport: () =>
    Effect.succeed({
      latestCpWatts,
      series: [],
      cpHistory: [],
    }),
  getRecords: () => Effect.fail(new InternalError({ message: "not implemented" })),
  listShoes: () => Effect.fail(new InternalError({ message: "not implemented" })),
  createShoe: () => Effect.fail(new InternalError({ message: "not implemented" })),
  updateShoe: () => Effect.fail(new InternalError({ message: "not implemented" })),
  listRoutes: () => Effect.fail(new InternalError({ message: "not implemented" })),
  createRoute: () => Effect.fail(new InternalError({ message: "not implemented" })),
  deleteRoute: () => Effect.fail(new InternalError({ message: "not implemented" })),
  listStretches: () => Effect.fail(new InternalError({ message: "not implemented" })),
  createStretch: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getSettings: () => Effect.fail(new InternalError({ message: "not implemented" })),
  updateSettings: () => Effect.fail(new InternalError({ message: "not implemented" })),
  applyRunMetricsUpdate: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getPlan: () => Effect.fail(new InternalError({ message: "not implemented" })),
  putPlan: () => Effect.fail(new InternalError({ message: "not implemented" })),
  getAccountDeletion: () => Effect.fail(new InternalError({ message: "not implemented" })),
  setAccountDeletion: () => Effect.fail(new InternalError({ message: "not implemented" })),
});

const PUBLIC_ENDPOINT_KEYS: ReadonlySet<string> = new Set([
  "GET /health",
  "POST /auth/passkey/register/options",
  "POST /auth/passkey/register/verify",
  "POST /auth/passkey/login/options",
  "POST /auth/passkey/login/verify",
  "POST /auth/watch/code",
  "POST /auth/watch/poll",
  "GET /map/manifest",
]);

const WATCH_ALLOWED_ENDPOINT_KEYS: ReadonlySet<string> = new Set([
  "GET /runs/next",
  "GET /prepared-runs",
  "PUT /runs/:runId/recording",
]);

const materializePath = (path: string): string =>
  Str.replace(/:([A-Za-z0-9_]+)/gu, "test_id")(path);

describe("the next prepared runs", () => {
  it.effect("returns an empty prepared runs list when no critical power is fitted yet", () =>
    Effect.gen(function* () {
      const backend = makeTestBackend(
        (token) =>
          token === "valid-token"
            ? Effect.succeed({
                userId: "user-1",
                deviceId: "device-1",
                tokenHash: "hash-1",
                scope: "full",
                expiresAt: 1_900_000_000_000,
              })
            : Effect.fail(new Unauthorized({ message: "Invalid session." })),
        null,
      );
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const response = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/next", {
            headers: { authorization: "Bearer valid-token" },
          }),
        ),
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.json());
      const document = yield* Schema.decodeUnknownEffect(PreparedRuns)(body);
      expect(document).toEqual({ version: 1, runs: [] });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "compiles the starter threshold workout with absolute watt targets when critical power is fitted",
    () =>
      Effect.gen(function* () {
        const backend = makeTestBackend(
          (token) =>
            token === "watch-token"
              ? Effect.succeed({
                  userId: "user-1",
                  deviceId: "watch-1",
                  tokenHash: "hash-watch",
                  scope: "watch",
                  expiresAt: 1_900_000_000_000,
                })
              : Effect.fail(new Unauthorized({ message: "Invalid session." })),
          300,
        );
        const app = HttpRouter.toWebHandler(
          makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

        const expectedDate = DateTime.formatIsoDateUtc(DateTime.nowUnsafe());
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/next", {
              headers: { authorization: "Bearer watch-token" },
            }),
          ),
        );
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.json());
        const document = yield* Schema.decodeUnknownEffect(PreparedRuns)(body);
        expect(document.version).toBe(1);
        expect(document.runs).toHaveLength(1);

        const compiled = document.runs[0];
        expect(compiled).toBeDefined();
        expect(compiled?.id).toBe(`threshold-5x4m-${expectedDate}`);
        expect(compiled?.name).toBe("5 x 4 min threshold");
        expect(compiled?.date).toBe(expectedDate);
        expect(compiled?.family).toBe("reps");
        expect(compiled?.steps).toHaveLength(12);
        expect(compiled?.steps[0]).toEqual({
          name: "Warm-up",
          kind: "warmUp",
          end: { type: "time", seconds: 600 },
          target: { type: "power", minWatts: 210, maxWatts: 240 },
        });
        expect(compiled?.steps[1]).toEqual({
          name: "Threshold 1 of 5",
          kind: "work",
          end: { type: "time", seconds: 240 },
          target: { type: "power", minWatts: 294, maxWatts: 306 },
        });
        expect(compiled?.steps[2]).toEqual({
          name: "Recovery 1 of 5",
          kind: "recovery",
          end: { type: "time", seconds: 120 },
          target: { type: "power", minWatts: 195, maxWatts: 225 },
        });
        expect(compiled?.steps[11]).toEqual({
          name: "Cool-down",
          kind: "coolDown",
          end: { type: "time", seconds: 600 },
          target: { type: "power", minWatts: 195, maxWatts: 225 },
        });
      }).pipe(Effect.scoped),
  );
});

describe("ADR 0009 endpoint authentication coverage", () => {
  it.effect("returns 401 when unauthenticated for every protected endpoint in LeveretApi", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(apiRoutes.pipe(Layer.provide(HttpServer.layerServices)), {
        disableLogger: true,
      });
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const endpoints: Array<{ readonly method: string; readonly path: string }> = [];
      HttpApi.reflect(LeveretApi, {
        onGroup: () => {},
        onEndpoint: ({ endpoint }) => {
          endpoints.push({ method: endpoint.method, path: endpoint.path });
        },
      });

      const checkedProtected: Array<string> = [];
      for (const endpoint of endpoints) {
        const key = `${endpoint.method} ${endpoint.path}`;
        if (PUBLIC_ENDPOINT_KEYS.has(key)) {
          continue;
        }
        checkedProtected.push(key);
        const url = `http://localhost${materializePath(endpoint.path)}`;
        const init: RequestInit =
          endpoint.method === "GET" || endpoint.method === "HEAD"
            ? { method: endpoint.method }
            : {
                method: endpoint.method,
                headers: { "content-type": "application/json" },
                body: "{}",
              };
        const response = yield* Effect.promise(() => app.handler(new Request(url, init)));
        expect(response.status, `Expected 401 for unauthenticated ${key}`).toBe(401);
      }

      expect(checkedProtected).toContain("GET /runs/next");
      expect(checkedProtected).toContain("PUT /runs/:runId/recording");
      expect(checkedProtected).toContain("GET /runs");
      expect(checkedProtected).toContain("GET /runs/:runId");
      expect(checkedProtected).toContain("POST /imports/fit");
      expect(checkedProtected).toContain("POST /imports/strava");
      expect(checkedProtected).toContain("GET /account/mcp-tokens");
      expect(checkedProtected).toContain("POST /account/mcp-tokens");
      expect(checkedProtected).toContain("DELETE /account/mcp-tokens/:tokenId");
      expect(checkedProtected).toContain("GET /fitness");
      expect(checkedProtected).toContain("GET /auth/session");
      expect(checkedProtected).toContain("POST /auth/logout");
      expect(checkedProtected).toContain("POST /auth/watch/claim");
    }).pipe(Effect.scoped),
  );

  it.effect("returns 403 for watch-scoped tokens on every non-watch protected endpoint", () =>
    Effect.gen(function* () {
      const backend = makeTestBackend((token) =>
        token === "watch-token"
          ? Effect.succeed({
              userId: "user-1",
              deviceId: "watch-1",
              tokenHash: "hash-watch",
              scope: "watch",
              expiresAt: 1_900_000_000_000,
            })
          : Effect.fail(new Unauthorized({ message: "Invalid session." })),
      );
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const endpoints: Array<{ readonly method: string; readonly path: string }> = [];
      HttpApi.reflect(LeveretApi, {
        onGroup: () => {},
        onEndpoint: ({ endpoint }) => {
          endpoints.push({ method: endpoint.method, path: endpoint.path });
        },
      });

      const sampleBodies: Readonly<Record<string, string>> = {
        "POST /auth/watch/claim": '{"code":"ABCDEF"}',
        "POST /imports/fit": '{"filename":"run.fit","fitBase64":"AA=="}',
        "POST /imports/strava": '{"activities":[{"path":"activities/1.fit","dataBase64":"AA=="}]}',
        "POST /account/mcp-tokens": '{"label":"Desk"}',
        "PATCH /runs/:runId": '{"title":"Tempo"}',
        "POST /runs/:runId/trim": '{"startSec":10,"endSec":60}',
        "POST /shoes": '{"brand":"Nike","model":"Pegasus"}',
        "PATCH /shoes/:shoeId": '{"customName":"Daily"}',
        "POST /routes":
          '{"name":"Park Loop","distanceM":5000,"elevationGainM":20,"shape":"loop","polyline":"abc"}',
        "POST /routes/snap":
          '{"waypoints":[{"lat":52.37,"lon":4.89},{"lat":52.38,"lon":4.9}],"preference":"pedestrian","snapToPaths":true}',
        "POST /routes/elevation": '{"polyline":"_p~iF~ps|U_ulLnnqC"}',
        "POST /stretches": '{"name":"Hill","distanceM":400,"elevationGainM":20,"avgGradePct":5}',
        "PATCH /settings": '{"distanceUnit":"mi"}',
        "PUT /plan": '{"goalRace":null,"blockWeeks":[],"adaptations":[]}',
      };

      const forbiddenChecked: Array<string> = [];
      for (const endpoint of endpoints) {
        const key = `${endpoint.method} ${endpoint.path}`;
        if (PUBLIC_ENDPOINT_KEYS.has(key) || WATCH_ALLOWED_ENDPOINT_KEYS.has(key)) {
          continue;
        }
        forbiddenChecked.push(key);
        const url = `http://localhost${materializePath(endpoint.path)}`;
        const init: RequestInit =
          endpoint.method === "GET" || endpoint.method === "HEAD"
            ? {
                method: endpoint.method,
                headers: { authorization: "Bearer watch-token" },
              }
            : {
                method: endpoint.method,
                headers: {
                  authorization: "Bearer watch-token",
                  "content-type": "application/json",
                },
                body: sampleBodies[key] ?? "{}",
              };
        const response = yield* Effect.promise(() => app.handler(new Request(url, init)));
        expect(response.status, `Expected 403 for watch-scoped token on ${key}`).toBe(403);
      }

      expect(forbiddenChecked).toContain("POST /auth/watch/claim");
      expect(forbiddenChecked).toContain("POST /imports/fit");
      expect(forbiddenChecked).toContain("GET /runs");
      expect(forbiddenChecked).toContain("GET /runs/:runId");
      expect(forbiddenChecked).toContain("PATCH /runs/:runId");
      expect(forbiddenChecked).toContain("DELETE /runs/:runId");
      expect(forbiddenChecked).toContain("POST /runs/:runId/trim");
      expect(forbiddenChecked).toContain("POST /runs/:runId/restore");
      expect(forbiddenChecked).toContain("GET /runs/:runId/export");
      expect(forbiddenChecked).toContain("GET /plan");
      expect(forbiddenChecked).toContain("PUT /plan");
      expect(forbiddenChecked).toContain("GET /account/sessions");
      expect(forbiddenChecked).toContain("DELETE /account/sessions/:sessionId");
      expect(forbiddenChecked).toContain("GET /account/export");
      expect(forbiddenChecked).toContain("GET /account/deletion");
      expect(forbiddenChecked).toContain("POST /account/deletion");
      expect(forbiddenChecked).toContain("DELETE /account/deletion");
      expect(forbiddenChecked).toContain("GET /fitness");
      expect(forbiddenChecked).toContain("GET /records");
      expect(forbiddenChecked).toContain("GET /shoes");
      expect(forbiddenChecked).toContain("POST /shoes");
      expect(forbiddenChecked).toContain("PATCH /shoes/:shoeId");
      expect(forbiddenChecked).toContain("GET /routes");
      expect(forbiddenChecked).toContain("POST /routes");
      expect(forbiddenChecked).toContain("DELETE /routes/:routeId");
      expect(forbiddenChecked).toContain("GET /stretches");
      expect(forbiddenChecked).toContain("POST /stretches");
      expect(forbiddenChecked).toContain("GET /settings");
      expect(forbiddenChecked).toContain("PATCH /settings");
      expect(forbiddenChecked).toContain("GET /auth/session");
      expect(forbiddenChecked).toContain("POST /auth/logout");

      const nextRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/next", {
            headers: { authorization: "Bearer watch-token" },
          }),
        ),
      );
      expect(nextRes.status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("returns 500 when session lookup fails due to a store outage", () =>
    Effect.gen(function* () {
      const backend = makeTestBackend(() =>
        Effect.fail(new InternalError({ message: "D1 unavailable" })),
      );
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const response = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/next", {
            headers: { authorization: "Bearer some-token" },
          }),
        ),
      );
      expect(response.status).toBe(500);
    }).pipe(Effect.scoped),
  );
});
