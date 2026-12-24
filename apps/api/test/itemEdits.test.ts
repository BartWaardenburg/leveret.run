/** The rename and the delete of a stretch, and the rename and the new drawing of a route. */
import { PreparedRuns } from "@leveret/contract/PreparedRun";
import { PreparedRunSet } from "@leveret/contract/PreparedRunV2";
import { type RouteDrawing, RouteListDocument, RouteResponse } from "@leveret/contract/Routes";
import {
  DeleteStretchResponse,
  StretchListDocument,
  StretchResponse,
} from "@leveret/contract/Stretches";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { readSnapshot, recordRun } from "../src/userStore/store.ts";
import { openPlanApiAt, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const OTHER = "other-token";
const TODAY = "2026-12-23";
const YESTERDAY = "2026-12-22";
const NOW = Date.parse(`${TODAY}T08:00:00Z`);

const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  body: unknown,
): Effect.Effect<S["Type"]> => Effect.orDie(Schema.decodeUnknownEffect(schema)(body));

/** The API at one moment, with a request that must succeed. */
const openApi = Effect.gen(function* () {
  const api = yield* openPlanApiAt(NOW);
  const done = <S extends Schema.Decoder<unknown, never>>(
    schema: S,
    method: string,
    path: string,
    body?: unknown,
    token = FULL,
  ): Effect.Effect<S["Type"]> =>
    Effect.gen(function* () {
      const reply = yield* api.call(token, method, path, body);
      expect(reply).toMatchObject({ status: 200 });
      return yield* decode(schema, reply.body);
    });
  const status = (method: string, path: string, body?: unknown, token = FULL) =>
    Effect.map(api.call(token, method, path, body), (reply) => reply.status);
  /** The status of a request that must write nothing. */
  const refused = (sql: UserStoreSql, method: string, path: string, body?: unknown) =>
    Effect.gen(function* () {
      const before = yield* Effect.orDie(readSnapshot(sql));
      const answer = yield* status(method, path, body);
      expect(yield* Effect.orDie(readSnapshot(sql))).toEqual(before);
      return answer;
    });
  return { ...api, done, status, refused };
});

type Api = Effect.Success<typeof openApi>;

const stretchBody = (id: string) => ({
  id,
  name: `Name of ${id}`,
  distanceM: 650,
  elevationGainM: 18,
  avgGradePct: 2.8,
  attempts: [
    {
      runId: "run-1",
      date: "2026-12-21",
      elapsedSeconds: 168,
      averagePowerW: 290,
      averageHeartRateBpm: 160,
    },
  ],
});

/** Two stretches with one attempt each. Gives the first one. */
const withStretches = (api: Api) =>
  Effect.gen(function* () {
    yield* Effect.orDie(recordRun(api.sql, runInput("run-1", "2026-12-21T07:00:00Z")));
    const { stretch } = yield* api.done(StretchResponse, "POST", "/stretches", stretchBody("a"));
    yield* api.done(StretchResponse, "POST", "/stretches", stretchBody("b"));
    return stretch;
  });

const listedStretches = (api: Api) =>
  Effect.map(api.done(StretchListDocument, "GET", "/stretches"), ({ stretches }) =>
    Arr.map(stretches, ({ id, name }) => `${id}: ${name}`),
  );

describe("the rename of a stretch", () => {
  it.effect("keeps its attempts and its place in the list", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const before = yield* withStretches(api);
      const { stretch } = yield* api.done(StretchResponse, "PATCH", "/stretches/a", {
        name: "Dyke",
        baseChangeSeq: before.changeSeq,
      });
      expect(stretch).toEqual({ ...before, name: "Dyke", changeSeq: stretch.changeSeq });
      expect(stretch.changeSeq).toBeGreaterThan(before.changeSeq);
      expect(yield* listedStretches(api)).toEqual(["b: Name of b", "a: Dyke"]);
      const { stretches } = yield* api.done(StretchListDocument, "GET", "/stretches");
      expect(stretches[1]).toEqual(stretch);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts from an old number, and accepts a repeat and a request without one", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withStretches(api);
      const rename = (name: string) => ({ name, baseChangeSeq: changeSeq });
      const first = yield* api.done(StretchResponse, "PATCH", "/stretches/a", rename("Dyke"));
      expect(yield* api.refused(api.sql, "PATCH", "/stretches/a", rename("Hill"))).toBe(409);
      const repeat = yield* api.done(StretchResponse, "PATCH", "/stretches/a", rename("Dyke"));
      expect(repeat).toEqual(first);
      const old = yield* api.done(StretchResponse, "PATCH", "/stretches/a", { name: "Old" });
      expect(old.stretch.name).toBe("Old");
    }).pipe(Effect.scoped),
  );

  it.effect("needs a name and a stretch of this user", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withStretches(api);
      expect([
        yield* api.refused(api.sql, "PATCH", "/stretches/a", { name: "" }),
        yield* api.refused(api.sql, "PATCH", "/stretches/none", { name: "Dyke" }),
        yield* api.status("PATCH", "/stretches/a", { name: "Dyke" }, OTHER),
      ]).toEqual([400, 404, 404]);
    }).pipe(Effect.scoped),
  );
});

describe("the archive of a stretch", () => {
  it.effect("keeps the stretch with its attempts and its name, and takes it back", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const before = yield* withStretches(api);
      const archive = { archived: true, baseChangeSeq: before.changeSeq };
      const { stretch } = yield* api.done(StretchResponse, "PATCH", "/stretches/a", archive);
      expect(stretch).toEqual({ ...before, archivedAt: NOW, changeSeq: stretch.changeSeq });
      expect(stretch.changeSeq).toBeGreaterThan(before.changeSeq);
      expect(yield* listedStretches(api)).toEqual(["b: Name of b", "a: Name of a"]);

      const repeat = yield* api.done(StretchResponse, "PATCH", "/stretches/a", archive);
      expect(repeat.stretch).toEqual(stretch);
      const renamed = yield* api.done(StretchResponse, "PATCH", "/stretches/a", { name: "Dyke" });
      expect(renamed.stretch).toMatchObject({ name: "Dyke", archivedAt: NOW });

      const back = yield* api.done(StretchResponse, "PATCH", "/stretches/a", { archived: false });
      expect(back.stretch).toEqual({
        ...before,
        name: "Dyke",
        changeSeq: back.stretch.changeSeq,
      });
      expect(back.stretch.changeSeq).toBeGreaterThan(renamed.stretch.changeSeq);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts from an old number, and an edit without values writes nothing", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withStretches(api);
      yield* api.done(StretchResponse, "PATCH", "/stretches/a", { name: "Dyke" });
      expect([
        yield* api.refused(api.sql, "PATCH", "/stretches/a", {
          archived: true,
          baseChangeSeq: changeSeq,
        }),
        yield* api.refused(api.sql, "PATCH", "/stretches/a", { archived: false }),
        yield* api.refused(api.sql, "PATCH", "/stretches/a", {}),
      ]).toEqual([409, 200, 200]);
    }).pipe(Effect.scoped),
  );
});

describe("the delete of a stretch", () => {
  it.effect("removes its attempts, and a repeat gives the first answer", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withStretches(api);
      const path = `/stretches/a?baseChangeSeq=${changeSeq}`;
      const first = yield* api.done(DeleteStretchResponse, "DELETE", path);
      expect(first.deletedStretchId).toBe("a");
      expect(yield* listedStretches(api)).toEqual(["b: Name of b"]);
      const rows = yield* api.sql.exec("SELECT stretch_id FROM stretch_attempts");
      expect(rows).toEqual([{ stretch_id: "b" }]);
      const before = yield* readSnapshot(api.sql);
      expect(yield* api.done(DeleteStretchResponse, "DELETE", path)).toEqual(first);
      expect(yield* readSnapshot(api.sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts after a rename, and a late create does not bring it back", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withStretches(api);
      yield* api.done(StretchResponse, "PATCH", "/stretches/a", { name: "Dyke" });
      const stale = `/stretches/a?baseChangeSeq=${changeSeq}`;
      expect(yield* api.refused(api.sql, "DELETE", stale)).toBe(409);
      yield* api.done(DeleteStretchResponse, "DELETE", "/stretches/a");
      expect(yield* api.refused(api.sql, "POST", "/stretches", stretchBody("a"))).toBe(409);
      expect(yield* api.refused(api.sql, "PATCH", "/stretches/a", { name: "Dyke" })).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.effect("needs a stretch of this user and a number", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withStretches(api);
      expect([
        yield* api.refused(api.sql, "DELETE", "/stretches/none"),
        yield* api.status("DELETE", "/stretches/a", undefined, OTHER),
        yield* api.refused(api.sql, "DELETE", "/stretches/a?baseChangeSeq=x"),
      ]).toEqual([404, 404, 400]);
    }).pipe(Effect.scoped),
  );
});

const POLYLINE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
const NEW_POLYLINE = "_p~iF~ps|U_ulLnnqC";

const BUILT = {
  id: "built",
  name: "Loop",
  distanceM: 5000.25,
  elevationGainM: 10,
  shape: "loop",
  polyline: POLYLINE,
  controlPoints: [
    { lat: 38.5, lon: -120.2 },
    { lat: 40.7, lon: -120.95 },
  ],
  preference: "trail",
};

const { controlPoints: _controlPoints, ...withoutControlPoints } = BUILT;
const IMPORTED = { ...withoutControlPoints, id: "imported", name: "File" };

const DRAWING: RouteDrawing = {
  distanceM: 3000,
  elevationGainM: 4,
  shape: "out_and_back",
  polyline: NEW_POLYLINE,
  controlPoints: [
    { lat: 38.5, lon: -120.2 },
    { lat: 39, lon: -120.5 },
  ],
};

/** A built route and an imported route, and the runs that use the built one. */
const withRoutes = (api: Api) =>
  Effect.gen(function* () {
    // The run gives the critical power, without which the watch gets no runs.
    yield* Effect.orDie(recordRun(api.sql, runInput("run-1", "2026-12-21T07:00:00Z")));
    const { route } = yield* api.done(RouteResponse, "POST", "/routes", BUILT);
    yield* api.done(RouteResponse, "POST", "/routes", IMPORTED);
    const put = (path: string, body: unknown) =>
      Effect.map(api.status("PUT", path, body), (status) => expect(status).toBe(200));
    yield* put("/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
    const uses = { routeId: "built" };
    yield* put("/scheduled-runs/past", runRequest(YESTERDAY, null, uses));
    yield* put("/scheduled-runs/today", runRequest(TODAY, null, uses));
    yield* put("/scheduled-runs/later", runRequest("2026-12-24", null, uses));
    yield* put(
      "/scheduled-runs/skipped",
      runRequest("2026-12-25", null, { ...uses, status: "skipped" }),
    );
    yield* put("/scheduled-runs/other", runRequest("2026-12-26", null, { routeId: "imported" }));
    return route;
  });

const RevisionRows = Schema.Array(Schema.Struct({ id: Schema.String, revision: Schema.Finite }));

const revisions = (sql: UserStoreSql) =>
  Effect.gen(function* () {
    const rows = yield* sql.exec("SELECT id, revision FROM scheduled_runs");
    return Record.fromEntries(
      Arr.map(yield* decode(RevisionRows, rows), ({ id, revision }) => [id, revision]),
    );
  });

const FIRST_REVISIONS = { past: 1, today: 1, later: 1, skipped: 1, other: 1 };

/** What the watch has of the runs with the built route. */
const watchRuns = (api: Api) =>
  Effect.map(
    api.done(PreparedRunSet, "GET", "/prepared-runs", undefined, WATCH),
    ({ routes, runs }) => ({
      lines: Arr.map(
        Arr.filter(routes ?? [], ({ id }) => id === "built"),
        ({ name, polyline }) => ({ name, polyline }),
      ),
      runs: Arr.map(
        Arr.filter(runs, ({ routeId }) => routeId === "built"),
        ({ id, routeHash }) => ({ id, routeHash }),
      ),
    }),
  );

describe("the speed of the route list", () => {
  it.effect("is the average of the recent runs, and absent without one", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const speed = Effect.map(
        api.done(RouteListDocument, "GET", "/routes"),
        ({ averageSpeedMps }) => averageSpeedMps,
      );
      expect(yield* speed).toBeUndefined();
      const day = 24 * 60 * 60 * 1000;
      for (const [id, daysAgo, distanceM] of [
        ["near", 3, 9000],
        ["nearer", 2, 12_600],
        ["far", 120, 20_000],
      ] as const) {
        yield* recordRun(api.sql, {
          ...runInput(id, "2026-12-01T08:00:00Z"),
          startedAt: NOW - daysAgo * day,
          durationSec: 3600,
          distanceM,
        });
      }
      expect(yield* speed).toBeCloseTo(3, 6);
    }).pipe(Effect.scoped),
  );
});

describe("the rename of a route", () => {
  it.effect("keeps its line, its place in the list and the revisions of its runs", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const before = yield* withRoutes(api);
      const { route } = yield* api.done(RouteResponse, "PATCH", "/routes/built", {
        name: "Dyke loop",
        baseChangeSeq: before.changeSeq,
      });
      expect(route).toEqual({ ...before, name: "Dyke loop", changeSeq: route.changeSeq });
      const { routes } = yield* api.done(RouteListDocument, "GET", "/routes");
      expect(Arr.map(routes, ({ name }) => name)).toEqual(["File", "Dyke loop"]);
      expect(routes[1]).toEqual(route);
      expect(yield* revisions(api.sql)).toEqual(FIRST_REVISIONS);
      expect((yield* watchRuns(api)).lines).toMatchObject([{ name: "Dyke loop" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts from an old number, and accepts a repeat", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withRoutes(api);
      const rename = (name: string) => ({ name, baseChangeSeq: changeSeq });
      const first = yield* api.done(RouteResponse, "PATCH", "/routes/built", rename("Dyke"));
      expect(yield* api.refused(api.sql, "PATCH", "/routes/built", rename("Hill"))).toBe(409);
      expect(yield* api.done(RouteResponse, "PATCH", "/routes/built", rename("Dyke"))).toEqual(
        first,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the drawing when the request sends it back", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withRoutes(api);
      const drawing: RouteDrawing = {
        ...DRAWING,
        polyline: POLYLINE,
        watchPolyline: NEW_POLYLINE,
        elevation: { source: "terrain", distanceM: [0, 3000], elevationM: [1, 5] },
        surfaceBreakdown: [{ label: "Gravel", pct: 100 }],
        waytypeBreakdown: [{ label: "Path", pct: 100 }],
      };
      const { route: before } = yield* api.done(RouteResponse, "PATCH", "/routes/built", {
        drawing,
      });
      expect(before).toMatchObject(drawing);
      const runs = yield* revisions(api.sql);
      const { route } = yield* api.done(RouteResponse, "PATCH", "/routes/built", {
        name: "Dyke loop",
        drawing: Struct.omit(before, ["id", "name", "changeSeq"]),
        baseChangeSeq: before.changeSeq,
      });
      expect(route).toEqual({ ...before, name: "Dyke loop", changeSeq: route.changeSeq });
      expect(yield* revisions(api.sql)).toEqual(runs);
    }).pipe(Effect.scoped),
  );

  it.effect("needs a name and a route of this user", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withRoutes(api);
      expect([
        yield* api.refused(api.sql, "PATCH", "/routes/built", { name: "" }),
        yield* api.refused(api.sql, "PATCH", "/routes/none", { name: "Dyke" }),
        yield* api.status("PATCH", "/routes/built", { name: "Dyke" }, OTHER),
      ]).toEqual([400, 404, 404]);
    }).pipe(Effect.scoped),
  );
});

describe("the new drawing of a route", () => {
  it.effect("replaces the line under the same identifier, and leaves nothing of the old one", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const before = yield* withRoutes(api);
      const { route } = yield* api.done(RouteResponse, "PATCH", "/routes/built", {
        drawing: DRAWING,
        baseChangeSeq: before.changeSeq,
      });
      expect(route).toMatchObject({ ...DRAWING, id: "built", name: "Loop" });
      expect(route.watchPolyline).not.toBe(before.watchPolyline);
      const { routes } = yield* api.done(RouteListDocument, "GET", "/routes");
      expect(routes).toHaveLength(2);
      expect(routes[1]).toEqual(route);
      const [row] = yield* api.sql.exec("SELECT preference FROM routes WHERE id = 'built'");
      expect(row).toEqual({ preference: "trail" });
    }).pipe(Effect.scoped),
  );

  it.effect("reaches the planned runs of today and later, and the watch", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withRoutes(api);
      const before = yield* watchRuns(api);
      expect(before.lines).toMatchObject([{ polyline: POLYLINE }]);
      yield* api.done(RouteResponse, "PATCH", "/routes/built", { drawing: DRAWING });
      expect(yield* revisions(api.sql)).toEqual({ ...FIRST_REVISIONS, today: 2, later: 2 });
      const after = yield* watchRuns(api);
      expect(after.lines).toMatchObject([{ polyline: NEW_POLYLINE }]);
      expect(after.runs).toHaveLength(before.runs.length);
      for (const [index, run] of after.runs.entries()) {
        expect(run.id).not.toBe(before.runs[index]?.id);
        expect(run.routeHash).not.toBe(before.runs[index]?.routeHash);
      }
      // The first version of the document has no routes. There, only the new identifiers show the change.
      const first = yield* api.done(PreparedRuns, "GET", "/runs/next", undefined, WATCH);
      const firstIds = Arr.map(first.runs, ({ id }) => id);
      expect(firstIds).toEqual(expect.arrayContaining(Arr.map(after.runs, ({ id }) => id)));
      expect(first.runs[0]).not.toHaveProperty("routeId");
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts from an old number, and a repeat raises no revision", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { changeSeq } = yield* withRoutes(api);
      const body = { name: "Short", drawing: DRAWING, baseChangeSeq: changeSeq };
      const first = yield* api.done(RouteResponse, "PATCH", "/routes/built", body);
      const before = yield* readSnapshot(api.sql);
      expect(yield* api.done(RouteResponse, "PATCH", "/routes/built", body)).toEqual(first);
      expect(yield* readSnapshot(api.sql)).toEqual(before);
      const other = { ...body, drawing: { ...DRAWING, distanceM: 3100 } };
      expect(yield* api.refused(api.sql, "PATCH", "/routes/built", other)).toBe(409);
    }).pipe(Effect.scoped),
  );

  it.effect("is refused for an imported route and for a line without control points", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* withRoutes(api);
      const noPoints = { ...DRAWING, controlPoints: [] };
      expect([
        yield* api.refused(api.sql, "PATCH", "/routes/imported", { drawing: DRAWING }),
        yield* api.refused(api.sql, "PATCH", "/routes/built", { drawing: noPoints }),
      ]).toEqual([400, 400]);
      const renamed = yield* api.done(RouteResponse, "PATCH", "/routes/imported", { name: "A" });
      expect(renamed.route.name).toBe("A");
    }).pipe(Effect.scoped),
  );
});
