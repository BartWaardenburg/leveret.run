import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import { RecordsDocument } from "@leveret/contract/Records";
import { DeleteRouteResponse, RouteListDocument, RouteResponse } from "@leveret/contract/Routes";
import { DeleteRunResponse, UpdateRunResponse } from "@leveret/contract/Runs";
import { SettingsDocument } from "@leveret/contract/Settings";
import { ShoeListDocument, ShoeResponse } from "@leveret/contract/Shoes";
import { StretchListDocument, StretchResponse } from "@leveret/contract/Stretches";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { DatabaseSync } from "node:sqlite";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
import {
  createRoute,
  createShoe,
  createStretch,
  deleteRoute,
  getAccountDeletion,
  getPlan,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  listStretches,
  putPlan,
  setAccountDeletion,
  updateSettings,
  updateShoe,
} from "../src/userStore/entities.ts";
import {
  type SqlParam,
  type SqlRow,
  UserStoreError,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  recordRun,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";

const SqlCellSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Null,
  Schema.instanceOf(ArrayBuffer),
]);
const SqlRowSchema = Schema.Record(Schema.String, SqlCellSchema);

const toSqliteValue = (param: SqlParam): string | number | null | Uint8Array =>
  param instanceof ArrayBuffer ? new Uint8Array(param) : param;

const makeMemorySql = (db: DatabaseSync): UserStoreSql => {
  let depth = 0;
  return {
    exec: (query, params = []) =>
      Effect.gen(function* () {
        const rawRows = yield* Effect.try({
          try: () => {
            const stmt = db.prepare(query);
            const bound = Arr.map(params, toSqliteValue);
            return stmt.columns().length > 0 ? stmt.all(...bound) : (stmt.run(...bound), []);
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.exec",
              message: String(error),
            }),
        });
        const decoded: Array<SqlRow> = [];
        for (const raw of rawRows) {
          const row = yield* Schema.decodeUnknownEffect(SqlRowSchema)(raw).pipe(
            Effect.mapError(
              (error) =>
                new UserStoreError({
                  operation: "sqlite.decode",
                  message: String(error),
                }),
            ),
          );
          decoded.push(row);
        }
        return decoded;
      }),
    transaction: (effect) =>
      Effect.acquireUseRelease(
        Effect.try({
          try: () => {
            const name = `sp_${depth}`;
            depth += 1;
            db.exec(depth === 1 ? "BEGIN" : `SAVEPOINT ${name}`);
            return { depthAtEntry: depth, name };
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.begin",
              message: String(error),
            }),
        }),
        () => effect,
        ({ depthAtEntry, name }, exit) =>
          Effect.sync(() => {
            depth = depthAtEntry - 1;
            if (exit._tag === "Success") {
              db.exec(depthAtEntry === 1 ? "COMMIT" : `RELEASE SAVEPOINT ${name}`);
            } else {
              db.exec(depthAtEntry === 1 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${name}`);
            }
          }),
      ),
  };
};

const mapStoreError = <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, InternalError> =>
  eff.pipe(Effect.mapError((error) => new InternalError({ message: String(error) })));

const makeSqliteBackend = (sql: UserStoreSql, deletedKeys?: Array<string>): ApiBackend => ({
  auth: {
    secureCookie: false,
    beginRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    completeRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    beginLogin: Effect.fail(new InternalError({ message: "not implemented" })),
    completeLogin: () => Effect.fail(new InternalError({ message: "not implemented" })),
    verifySessionToken: (token) =>
      token === "full-token"
        ? Effect.succeed({
            userId: "user-1",
            deviceId: "dev-1",
            tokenHash: "hash-1",
            scope: "full",
            expiresAt: 1_900_000_000_000,
          })
        : Effect.fail(new Unauthorized({ message: "Invalid session." })),
    logoutSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    createWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    claimWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    pollWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    listSessions: () => Effect.succeed([]),
    revokeSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    revokeNonCurrentSessionsForDeletion: () => Effect.void,
  },
  putRunObjectCreateOnly: () => Effect.void,
  getRunObject: () => Effect.succeed(null),
  deleteRunObject: (key) =>
    Effect.sync(() => {
      deletedKeys?.push(key);
    }),
  recordRun: (_userId, input) => mapStoreError(recordRun(sql, input)),
  recordWatchRecording: (_userId, input) => mapStoreError(recordWatchRecording(sql, input)),
  listRuns: () => mapStoreError(listRuns(sql)),
  getRun: (_userId, runId) => mapStoreError(getRun(sql, runId)),
  updateRun: (_userId, runId, patch) => mapStoreError(updateRun(sql, runId, patch)),
  deleteRun: (_userId, runId) => mapStoreError(deleteRun(sql, runId)),
  getFitnessReport: () => mapStoreError(getFitnessReport(sql)),
  getRecords: (_userId, year) => mapStoreError(getRecords(sql, year)),
  listShoes: () => mapStoreError(listShoes(sql)),
  createShoe: (_userId, id, input) => mapStoreError(createShoe(sql, id, input)),
  updateShoe: (_userId, shoeId, patch) => mapStoreError(updateShoe(sql, shoeId, patch)),
  listRoutes: () => mapStoreError(listRoutes(sql)),
  createRoute: (_userId, id, input) => mapStoreError(createRoute(sql, id, input)),
  deleteRoute: (_userId, routeId) => mapStoreError(deleteRoute(sql, routeId)),
  listStretches: () => mapStoreError(listStretches(sql)),
  createStretch: (_userId, id, input) => mapStoreError(createStretch(sql, id, input)),
  getSettings: () => mapStoreError(getSettings(sql)),
  updateSettings: (_userId, patch) => mapStoreError(updateSettings(sql, patch)),
  applyRunMetricsUpdate: (_userId, runId, update) =>
    mapStoreError(applyRunMetricsUpdate(sql, runId, update)),
  getPlan: () => mapStoreError(getPlan(sql)),
  putPlan: (_userId, input, nowMs) => mapStoreError(putPlan(sql, input, nowMs)),
  getAccountDeletion: () => mapStoreError(getAccountDeletion(sql)),
  setAccountDeletion: (_userId, scheduledForMs, nowMs) =>
    mapStoreError(setAccountDeletion(sql, scheduledForMs, nowMs)),
});

const authHeaders = {
  authorization: "Bearer full-token",
  "content-type": "application/json",
};

const JsonString = Schema.fromJsonString(Schema.Unknown);
const toJson = (value: unknown): Effect.Effect<string, Schema.SchemaError> =>
  Schema.encodeUnknownEffect(JsonString)(value);

describe("Wave 1 HTTP CRUD routes backed by UserStore v6", () => {
  it.effect(
    "handles CRUD for shoes, routes, stretches, settings, records, and run patch/delete",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = makeMemorySql(db);

        yield* recordRun(sql, {
          id: "run-http-1",
          sourceId: "fit:http:1",
          filename: "sunday.fit",
          startedAt: Date.parse("2026-12-01T08:00:00.000Z"),
          durationSec: 1500,
          distanceM: 5200,
          averagePowerW: 270,
          maxPowerW: 320,
          averageHeartRateBpm: 155,
          maxHeartRateBpm: 170,
          averageSpeedMps: 3.46,
          averageCadenceSpm: 178,
          elevationGainM: 25,
          strydCpWatts: null,
          signature64: {
            paceSecPerKm: Array.from({ length: 64 }, () => 289),
            heartRateBpm: Array.from({ length: 64 }, () => 155),
          },
          bestPowers: [{ durationSec: 300, watts: 300 }],
          bestEfforts: [
            {
              distanceM: 1000,
              runId: "run-http-1",
              elapsedSeconds: 245,
              date: "2026-12-01",
              avgPower: 280,
              avgHr: 160,
            },
          ],
          powerW: Array.from({ length: 1500 }, () => 270),
          sampleObjectKey: "u1/runs/run-http-1/s.bin",
          sampleSha256: "s",
          originalObjectKey: "u1/runs/run-http-1/o.fit",
          originalSha256: "o",
        });

        const app = HttpRouter.toWebHandler(
          makeApiRoutes(makeSqliteBackend(sql)).pipe(Layer.provide(HttpServer.layerServices)),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

        const createShoeBody = yield* toJson({
          brand: "Asics",
          model: "Superblast 2",
          startingKm: 10,
          limitKm: 600,
          defaultFamilies: ["long"],
        });
        const createShoeRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/shoes", {
              method: "POST",
              headers: authHeaders,
              body: createShoeBody,
            }),
          ),
        );
        expect(createShoeRes.status).toBe(200);
        const createdShoe = yield* Schema.decodeUnknownEffect(ShoeResponse)(
          yield* Effect.promise(() => createShoeRes.json()),
        );
        expect(createdShoe.shoe.brand).toBe("Asics");

        const patchRunBody = yield* toJson({
          title: "Sunday Easy 5k",
          family: "easy",
          shoeId: createdShoe.shoe.id,
          effort: 3,
          note: "Relaxed legs",
          surface: "road",
        });
        const patchRunRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/run-http-1", {
              method: "PATCH",
              headers: authHeaders,
              body: patchRunBody,
            }),
          ),
        );
        expect(patchRunRes.status).toBe(200);
        const patchedRun = yield* Schema.decodeUnknownEffect(UpdateRunResponse)(
          yield* Effect.promise(() => patchRunRes.json()),
        );
        expect(patchedRun.run.title).toBe("Sunday Easy 5k");
        expect(patchedRun.run.shoeId).toBe(createdShoe.shoe.id);

        const listShoesRes = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/shoes", { headers: authHeaders })),
        );
        const shoeList = yield* Schema.decodeUnknownEffect(ShoeListDocument)(
          yield* Effect.promise(() => listShoesRes.json()),
        );
        expect(shoeList.shoes[0]?.loggedKm).toBeCloseTo(5.2, 2);

        const patchShoeBody = yield* toJson({ customName: "Daily cruiser" });
        const patchShoeRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/shoes/${createdShoe.shoe.id}`, {
              method: "PATCH",
              headers: authHeaders,
              body: patchShoeBody,
            }),
          ),
        );
        expect(patchShoeRes.status).toBe(200);
        const patchedShoe = yield* Schema.decodeUnknownEffect(ShoeResponse)(
          yield* Effect.promise(() => patchShoeRes.json()),
        );
        expect(patchedShoe.shoe.customName).toBe("Daily cruiser");

        const createRouteBody = yield* toJson({
          name: "River out-and-back",
          distanceM: 8000,
          elevationGainM: 30,
          shape: "out_and_back",
          surfaceBreakdown: [{ label: "paved", pct: 100 }],
          waytypeBreakdown: [{ label: "path", pct: 100 }],
          polyline: "poly_xyz",
        });
        const createRouteRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/routes", {
              method: "POST",
              headers: authHeaders,
              body: createRouteBody,
            }),
          ),
        );
        expect(createRouteRes.status).toBe(200);
        const createdRoute = yield* Schema.decodeUnknownEffect(RouteResponse)(
          yield* Effect.promise(() => createRouteRes.json()),
        );

        const listRoutesRes = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/routes", { headers: authHeaders })),
        );
        const routeList = yield* Schema.decodeUnknownEffect(RouteListDocument)(
          yield* Effect.promise(() => listRoutesRes.json()),
        );
        expect(routeList.routes).toHaveLength(1);

        const createStretchBody = yield* toJson({
          name: "Bridge hill",
          routeId: createdRoute.route.id,
          distanceM: 500,
          elevationGainM: 18,
          avgGradePct: 3.6,
          attempts: [
            {
              runId: "run-http-1",
              date: "2026-12-01",
              elapsedSeconds: 120,
              averagePowerW: 300,
              averageHeartRateBpm: 160,
            },
          ],
        });
        const createStretchRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/stretches", {
              method: "POST",
              headers: authHeaders,
              body: createStretchBody,
            }),
          ),
        );
        expect(createStretchRes.status).toBe(200);
        const createdStretch = yield* Schema.decodeUnknownEffect(StretchResponse)(
          yield* Effect.promise(() => createStretchRes.json()),
        );
        expect(createdStretch.stretch.attempts[0]?.efficiencyWPerBpm).toBeCloseTo(1.875, 3);

        const listStretchesRes = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/stretches", { headers: authHeaders })),
        );
        const stretchList = yield* Schema.decodeUnknownEffect(StretchListDocument)(
          yield* Effect.promise(() => listStretchesRes.json()),
        );
        expect(stretchList.stretches).toHaveLength(1);

        const deleteRouteRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/routes/${createdRoute.route.id}`, {
              method: "DELETE",
              headers: authHeaders,
            }),
          ),
        );
        expect(deleteRouteRes.status).toBe(200);
        const deletedRoute = yield* Schema.decodeUnknownEffect(DeleteRouteResponse)(
          yield* Effect.promise(() => deleteRouteRes.json()),
        );
        expect(deletedRoute.deletedRouteId).toBe(createdRoute.route.id);

        const recordsRes = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/records", { headers: authHeaders })),
        );
        expect(recordsRes.status).toBe(200);
        const records = yield* Schema.decodeUnknownEffect(RecordsDocument)(
          yield* Effect.promise(() => recordsRes.json()),
        );
        const oneKm = Option.getOrUndefined(
          Arr.findFirst(records.distances, (d) => d.distanceM === 1000),
        );
        expect(oneKm?.allTime).toHaveLength(1);
        expect(oneKm?.allTime[0]?.elapsedSeconds).toBeCloseTo(245, 4);

        const getSettingsRes = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/settings", { headers: authHeaders })),
        );
        expect(getSettingsRes.status).toBe(200);
        const initialSettings = yield* Schema.decodeUnknownEffect(SettingsDocument)(
          yield* Effect.promise(() => getSettingsRes.json()),
        );
        expect(initialSettings.settings.distanceUnit).toBe("km");

        const patchSettingsBody = yield* toJson({
          distanceUnit: "mi",
          powerSmoothingSec: 30,
          cpMode: "manual",
          manualCpWatts: 280,
        });
        const patchSettingsRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/settings", {
              method: "PATCH",
              headers: authHeaders,
              body: patchSettingsBody,
            }),
          ),
        );
        expect(patchSettingsRes.status).toBe(200);
        const updatedSettings = yield* Schema.decodeUnknownEffect(SettingsDocument)(
          yield* Effect.promise(() => patchSettingsRes.json()),
        );
        expect(updatedSettings.settings.distanceUnit).toBe("mi");
        expect(updatedSettings.settings.powerSmoothingSec).toBe(30);
        expect(updatedSettings.settings.manualCpWatts).toBe(280);

        const deleteRunRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/run-http-1", {
              method: "DELETE",
              headers: authHeaders,
            }),
          ),
        );
        expect(deleteRunRes.status).toBe(200);
        const deletedRun = yield* Schema.decodeUnknownEffect(DeleteRunResponse)(
          yield* Effect.promise(() => deleteRunRes.json()),
        );
        expect(deletedRun.deletedRunId).toBe("run-http-1");

        const missingDeleteRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/run-http-1", {
              method: "DELETE",
              headers: authHeaders,
            }),
          ),
        );
        expect(missingDeleteRes.status).toBe(404);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "enforces referential integrity, deletes R2 objects, and recomputes CP on run delete",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = makeMemorySql(db);
        const deletedKeys: Array<string> = [];
        const baseTs = Date.UTC(2026, 11, 10, 8, 0, 0);
        const makeRun = (
          id: string,
          startedAt: number,
          bestPowers: ReadonlyArray<{ readonly durationSec: number; readonly watts: number }>,
        ) => ({
          id,
          sourceId: `fit:${id}`,
          filename: `${id}.fit`,
          startedAt,
          durationSec: 1500,
          distanceM: 5200,
          averagePowerW: 300,
          maxPowerW: 360,
          averageHeartRateBpm: 155,
          maxHeartRateBpm: 170,
          averageSpeedMps: 3.46,
          averageCadenceSpm: 178,
          elevationGainM: 25,
          strydCpWatts: null,
          signature64: {
            paceSecPerKm: Array.from({ length: 64 }, () => 289),
            heartRateBpm: Array.from({ length: 64 }, () => 155),
          },
          bestPowers,
          bestEfforts: [],
          powerW: Array.from({ length: 1500 }, () => 300),
          sampleObjectKey: `u1/runs/${id}/samples.bin`,
          sampleSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          originalObjectKey: `u1/runs/${id}/original.fit`,
          originalSha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        });

        yield* recordRun(
          sql,
          makeRun("run-high-cp", baseTs, [
            { durationSec: 120, watts: 450 + 15_000 / 120 },
            { durationSec: 300, watts: 450 + 15_000 / 300 },
            { durationSec: 600, watts: 450 + 15_000 / 600 },
            { durationSec: 900, watts: 450 + 15_000 / 900 },
          ]),
        );
        yield* recordRun(
          sql,
          makeRun("run-low-cp", baseTs + 86_400_000, [
            { durationSec: 120, watts: 270 + 15_000 / 120 },
            { durationSec: 300, watts: 270 + 15_000 / 300 },
            { durationSec: 600, watts: 270 + 15_000 / 600 },
            { durationSec: 900, watts: 270 + 15_000 / 900 },
          ]),
        );

        const beforeFitness = yield* getFitnessReport(sql);
        expect(beforeFitness.latestCpWatts).toBeGreaterThan(400);

        const app = HttpRouter.toWebHandler(
          makeApiRoutes(makeSqliteBackend(sql, deletedKeys)).pipe(
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

        const badShoeBody = yield* toJson({ shoeId: "missing-shoe" });
        const badShoeRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/run-high-cp", {
              method: "PATCH",
              headers: authHeaders,
              body: badShoeBody,
            }),
          ),
        );
        expect(badShoeRes.status).toBe(400);

        const badStretchRouteBody = yield* toJson({
          name: "Bad Route Stretch",
          routeId: "missing-route",
          distanceM: 1000,
          elevationGainM: 10,
          avgGradePct: 1,
        });
        const badStretchRouteRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/stretches", {
              method: "POST",
              headers: authHeaders,
              body: badStretchRouteBody,
            }),
          ),
        );
        expect(badStretchRouteRes.status).toBe(400);

        const badStretchRunBody = yield* toJson({
          name: "Bad Run Stretch",
          distanceM: 1000,
          elevationGainM: 10,
          avgGradePct: 1,
          attempts: [
            {
              runId: "missing-run",
              date: "2026-12-10",
              elapsedSeconds: 240,
              averagePowerW: 300,
              averageHeartRateBpm: 165,
            },
          ],
        });
        const badStretchRunRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/stretches", {
              method: "POST",
              headers: authHeaders,
              body: badStretchRunBody,
            }),
          ),
        );
        expect(badStretchRunRes.status).toBe(400);

        const routeBody = yield* toJson({
          name: "Amstel Loop",
          distanceM: 10000,
          elevationGainM: 20,
          shape: "loop",
          surfaceBreakdown: [{ label: "Asphalt", pct: 100 }],
          waytypeBreakdown: [{ label: "Path", pct: 100 }],
          polyline: "52.35,4.90;52.36,4.91",
        });
        const routeRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/routes", {
              method: "POST",
              headers: authHeaders,
              body: routeBody,
            }),
          ),
        );
        const createdRoute = yield* Schema.decodeUnknownEffect(RouteResponse)(
          yield* Effect.promise(() => routeRes.json()),
        );

        const stretchBody = yield* toJson({
          name: "Bridge Climb",
          routeId: createdRoute.route.id,
          distanceM: 1200,
          elevationGainM: 30,
          avgGradePct: 2.5,
          attempts: [
            {
              runId: "run-high-cp",
              date: "2026-12-10",
              elapsedSeconds: 268,
              averagePowerW: 300,
              averageHeartRateBpm: 168,
            },
          ],
        });
        const stretchRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/stretches", {
              method: "POST",
              headers: authHeaders,
              body: stretchBody,
            }),
          ),
        );
        expect(stretchRes.status).toBe(200);

        const delRouteRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/routes/${createdRoute.route.id}`, {
              method: "DELETE",
              headers: authHeaders,
            }),
          ),
        );
        expect(delRouteRes.status).toBe(200);

        const delRunRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/runs/run-high-cp", {
              method: "DELETE",
              headers: authHeaders,
            }),
          ),
        );
        expect(delRunRes.status).toBe(200);
        expect(deletedKeys).toEqual([
          "u1/runs/run-high-cp/samples.bin",
          "u1/runs/run-high-cp/original.fit",
        ]);

        const stretchesAfter = yield* listStretches(sql);
        expect(stretchesAfter[0]?.routeId).toBeNull();
        expect(stretchesAfter[0]?.attempts).toHaveLength(0);

        const afterFitness = yield* getFitnessReport(sql);
        expect(afterFitness.latestCpWatts).toBeLessThan(300);
      }).pipe(Effect.scoped),
  );
});
