import { LeveretApi } from "@leveret/contract/Api";
import { InternalError } from "@leveret/contract/Errors";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
import { apiRoutes } from "./support/stubBackend.ts";
import { makeSqliteBackend, openMemoryStore } from "./support/userStore.ts";

const PUBLIC_ENDPOINT_KEYS: ReadonlySet<string> = new Set([
  "GET /health",
  "POST /auth/passkey/register/options",
  "POST /auth/passkey/register/verify",
  "POST /auth/passkey/login/options",
  "POST /auth/passkey/login/verify",
  "POST /auth/watch/code",
  "POST /auth/watch/poll",
  "GET /map/manifest",
  "GET /map/places",
]);

const WATCH_ALLOWED_ENDPOINT_KEYS: ReadonlySet<string> = new Set([
  "GET /runs/next",
  "GET /prepared-runs",
  "PUT /runs/:runId/recording",
  "POST /auth/logout",
]);

const PLAN_ENDPOINT_KEYS: Array<string> = [
  "GET /workouts",
  "GET /workouts/catalogue",
  "PUT /workouts/:workoutId",
  "DELETE /workouts/:workoutId",
  "GET /scheduled-runs",
  "PUT /scheduled-runs/:scheduledRunId",
  "DELETE /scheduled-runs/:scheduledRunId",
  "POST /scheduled-runs/batch",
];

const WORKOUT_BODY =
  '{"workout":{"version":1,"id":"test_id","name":"Easy","family":"easy","elements":[{"type":"step","kind":"work","name":"Easy","end":{"type":"seconds","seconds":600},"target":{"type":"none"}}]},"autoName":false}';
const SCHEDULED_RUN_BODY =
  '{"date":"2026-12-22","source":{"type":"saved","workoutId":"w-1"},"status":"planned"}';

const materializePath = (path: string): string =>
  Str.replace(/:([A-Za-z0-9_]+)/gu, "test_id")(path);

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
      expect(checkedProtected).toEqual(expect.arrayContaining(PLAN_ENDPOINT_KEYS));
    }).pipe(Effect.scoped),
  );

  it.effect("returns 403 for watch-scoped tokens on every non-watch protected endpoint", () =>
    Effect.gen(function* () {
      const backend = makeSqliteBackend(yield* openMemoryStore);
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
        "POST /auth/passkey/check/verify": '{"challengeId":"challenge-1","response":{}}',
        "POST /imports/fit": '{"filename":"run.fit","fitBase64":"AA=="}',
        "POST /imports/strava": '{"activities":[{"path":"activities/1.fit","dataBase64":"AA=="}]}',
        "POST /account/passkeys": '{"challengeId":"challenge-1","response":{}}',
        "PATCH /account/passkeys/:passkeyId": '{"label":"Desk"}',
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
        "PATCH /stretches/:stretchId": '{"name":"Hill"}',
        "PATCH /settings": '{"distanceUnit":"mi"}',
        "PUT /plan": '{"goalRace":null,"blockWeeks":[],"adaptations":[]}',
        "PUT /workouts/:workoutId": WORKOUT_BODY,
        "PUT /scheduled-runs/:scheduledRunId": SCHEDULED_RUN_BODY,
        "POST /scheduled-runs/batch": `{"operations":[{"type":"put","id":"s-1","run":${SCHEDULED_RUN_BODY}}]}`,
      };
      const sampleQueries: Readonly<Record<string, string>> = {
        "GET /account/export/files": "?archive=0",
        "GET /scheduled-runs": "?from=2026-12-21&to=2026-12-27",
        "DELETE /scheduled-runs/:scheduledRunId": "?baseRevision=1",
        "DELETE /workouts/:workoutId": "?baseRevision=1",
        "POST /trash/runs/:runId/restore": "?baseChangeSeq=1",
      };

      const forbiddenChecked: Array<string> = [];
      for (const endpoint of endpoints) {
        const key = `${endpoint.method} ${endpoint.path}`;
        if (PUBLIC_ENDPOINT_KEYS.has(key) || WATCH_ALLOWED_ENDPOINT_KEYS.has(key)) {
          continue;
        }
        forbiddenChecked.push(key);
        const url = `http://localhost${materializePath(endpoint.path)}${sampleQueries[key] ?? ""}`;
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
      expect(forbiddenChecked).toContain("GET /account/passkeys");
      expect(forbiddenChecked).toContain("DELETE /account/passkeys/:passkeyId");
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
      expect(forbiddenChecked).toContain("PATCH /stretches/:stretchId");
      expect(forbiddenChecked).toContain("DELETE /stretches/:stretchId");
      expect(forbiddenChecked).toContain("PATCH /routes/:routeId");
      expect(forbiddenChecked).toContain("GET /settings");
      expect(forbiddenChecked).toContain("PATCH /settings");
      expect(forbiddenChecked).toContain("GET /auth/session");
      expect(forbiddenChecked).toEqual(expect.arrayContaining(PLAN_ENDPOINT_KEYS));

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
      const working = makeSqliteBackend(yield* openMemoryStore);
      const backend: ApiBackend = {
        ...working,
        auth: {
          ...working.auth,
          verifySessionToken: () => Effect.fail(new InternalError({ message: "D1 unavailable" })),
        },
      };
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
