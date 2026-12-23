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
import { makeApiRoutes } from "../src/http/routes.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";
import { endTrashTime } from "./support/trash.ts";
import { listRoutes } from "../src/userStore/entities.ts";
import { listStretches } from "../src/userStore/stretches.ts";
import { getFitnessReport, migrateStore, recordRun } from "../src/userStore/store.ts";
import { decodePolyline, encodePolyline } from "@leveret/models/Route";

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

        const deleteAgain = (runId: string) =>
          Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/runs/${runId}`, {
                method: "DELETE",
                headers: authHeaders,
              }),
            ),
          );
        const repeatedDeleteRes = yield* deleteAgain("run-http-1");
        expect(repeatedDeleteRes.status).toBe(200);
        expect(yield* Effect.promise(() => repeatedDeleteRes.json())).toEqual(deletedRun);
        expect((yield* deleteAgain("run-unknown")).status).toBe(404);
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
        expect(deletedKeys).toEqual([]);
        yield* endTrashTime(sql);
        yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/trash/runs/purge", {
              method: "POST",
              headers: authHeaders,
            }),
          ),
        );
        expect(new Set(deletedKeys)).toEqual(
          new Set(["u1/runs/run-high-cp/samples.bin", "u1/runs/run-high-cp/original.fit"]),
        );

        const stretchesAfter = (yield* listStretches(sql)).items;
        expect(stretchesAfter[0]?.routeId).toBeNull();
        expect(stretchesAfter[0]?.attempts).toHaveLength(0);

        const afterFitness = yield* getFitnessReport(sql);
        expect(afterFitness.latestCpWatts).toBeLessThan(300);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the control points, the watch line and the profile of a drawn route, and migrates a v8 store",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) => Effect.sync(() => opened.close()),
        );
        const sql = makeMemorySql(db);
        yield* migrateStore(sql, 8);
        yield* sql.exec(
          `INSERT INTO routes (id, name, distance_m, elevation_gain_m, shape, polyline, change_seq)
           VALUES ('route_old', 'Old import', 5000, 12, 'loop', '', 1)`,
        );
        const migrated = (yield* listRoutes(sql)).items;
        expect(migrated[0]).toMatchObject({
          id: "route_old",
          controlPoints: [],
          watchPolyline: "",
          elevation: null,
        });

        const app = HttpRouter.toWebHandler(
          makeApiRoutes(makeSqliteBackend(sql)).pipe(Layer.provide(HttpServer.layerServices)),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
        const post = (body: unknown) =>
          Effect.gen(function* () {
            const text = yield* toJson(body);
            const response = yield* Effect.promise(() =>
              app.handler(
                new Request("http://localhost/routes", {
                  method: "POST",
                  headers: authHeaders,
                  body: text,
                }),
              ),
            );
            expect(response.status).toBe(200);
            return yield* Schema.decodeUnknownEffect(RouteResponse)(
              yield* Effect.promise(() => response.json()),
            );
          });

        // A straight line north from the Dam: every inner point lies on the line.
        const line = Array.from({ length: 12 }, (_, index) => ({
          lat: 52.3731 + index * 0.0005,
          lon: 4.8926,
        }));
        const start = { lat: 52.3731, lon: 4.8926 };
        const end = { lat: 52.3786, lon: 4.8926 };
        const controlPoints = [start, end];
        const elevation = { source: "terrain", distanceM: [0, 30, 60], elevationM: [1, 2, 3] };
        const drawn = yield* post({
          name: "Dam north",
          distanceM: 611,
          elevationGainM: 0,
          shape: "point_to_point",
          polyline: encodePolyline(line),
          controlPoints,
          watchPolyline: encodePolyline(controlPoints),
          elevation,
          preference: "trail",
        });
        expect(drawn.route.controlPoints).toStrictEqual(controlPoints);
        expect(drawn.route.elevation).toStrictEqual(elevation);

        // Without a watch line, the API simplifies the polyline at 2.5 m.
        const imported = yield* post({
          name: "Dam north import",
          distanceM: 611,
          elevationGainM: 0,
          shape: "point_to_point",
          polyline: encodePolyline(line),
        });
        expect(decodePolyline(imported.route.watchPolyline)).toHaveLength(2);
        expect(imported.route.controlPoints).toStrictEqual([]);
        expect(imported.route.elevation).toBeNull();
        // A client without a profile sends 0 for a climb that it does not know.
        expect(imported.route.elevationGainM).toBeNull();
        expect(drawn.route.elevationGainM).toBe(0);

        const listed = (yield* listRoutes(sql)).items;
        const stored = Option.getOrUndefined(
          Arr.findFirst(listed, (route) => route.id === drawn.route.id),
        );
        expect(stored?.controlPoints).toStrictEqual(controlPoints);
        expect(stored?.watchPolyline).toBe(drawn.route.watchPolyline);
        expect(stored?.elevation).toStrictEqual(elevation);
      }).pipe(Effect.scoped),
  );

  it.effect("stores one route for two imports of one line at the same time", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const sql = makeMemorySql(db);
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(makeSqliteBackend(sql)).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const line = [
        { lat: 52.3731, lon: 4.8926 },
        { lat: 52.3786, lon: 4.8926 },
      ];
      const post = (body: object) =>
        Effect.gen(function* () {
          // The climb is absent, as in the JSON of a Swift client that does not know it.
          const text = yield* toJson({
            distanceM: 611,
            shape: "point_to_point",
            polyline: encodePolyline(line),
            ...body,
          });
          const response = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/routes", {
                method: "POST",
                headers: authHeaders,
                body: text,
              }),
            ),
          );
          expect(response.status).toBe(200);
          return yield* Schema.decodeUnknownEffect(RouteResponse)(
            yield* Effect.promise(() => response.json()),
          );
        });
      // A drawn route on the same line is another route.
      yield* post({ id: "drawn", name: "Drawn", controlPoints: line });
      const answers = yield* Effect.all(
        [post({ id: "one", name: "One" }), post({ id: "two", name: "Two" })],
        { concurrency: "unbounded" },
      );
      const [first, second] = answers;
      expect(second.route).toStrictEqual(first.route);
      expect(first.route.elevationGainM).toBeNull();
      expect(Arr.filter(answers, ({ deduplicated }) => deduplicated === true)).toHaveLength(1);
      // The repeat of the stored route is its own answer, not a duplicate.
      const repeat = yield* post({ id: first.route.id, name: first.route.name });
      expect(repeat.route).toStrictEqual(first.route);
      expect(repeat.deduplicated).toBeUndefined();
      const listed = (yield* listRoutes(sql)).items;
      expect(Arr.map(listed, ({ id }) => id)).toStrictEqual([first.route.id, "drawn"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stores and lists an unknown climb for a synthetic profile", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const sql = makeMemorySql(db);
      const app = HttpRouter.toWebHandler(
        makeApiRoutes(makeSqliteBackend(sql)).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const post = (path: string, body: unknown) =>
        Effect.gen(function* () {
          const text = yield* toJson(body);
          return yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost${path}`, {
                method: "POST",
                headers: authHeaders,
                body: text,
              }),
            ),
          );
        });
      const line = encodePolyline([
        { lat: 52.3731, lon: 4.8926 },
        { lat: 52.3786, lon: 4.8926 },
      ]);
      const synthetic = { source: "synthetic", distanceM: [0, 30], elevationM: [11, 17] };
      const created = yield* post("/routes", {
        name: "Synthetic climb",
        distanceM: 611,
        elevationGainM: 6,
        shape: "point_to_point",
        polyline: line,
        elevation: synthetic,
      });
      expect(created.status).toBe(200);
      const { route } = yield* Schema.decodeUnknownEffect(RouteResponse)(
        yield* Effect.promise(() => created.json()),
      );
      expect(route.elevationGainM).toBeNull();
      expect(route.elevation).toStrictEqual(synthetic);

      const list = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/routes", { headers: authHeaders })),
      );
      const listed = yield* Schema.decodeUnknownEffect(RouteListDocument)(
        yield* Effect.promise(() => list.json()),
      );
      expect(Arr.map(listed.routes, (saved) => saved.elevationGainM)).toStrictEqual([null]);
    }).pipe(Effect.scoped),
  );
});
