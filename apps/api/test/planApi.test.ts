import { AccountDeletionStatus, AccountExportDocument } from "@leveret/contract/Account";
import { PreparedRuns } from "@leveret/contract/PreparedRun";
import { PreparedRunSet } from "@leveret/contract/PreparedRunV2";
import { RouteResponse } from "@leveret/contract/Routes";
import { RunDetailDocument, RunListDocument } from "@leveret/contract/Runs";
import { ScheduledRunListDocument, ScheduledRunResponse } from "@leveret/contract/ScheduledRuns";
import { SettingsDocument } from "@leveret/contract/Settings";
import { WorkoutCatalogueDocument, WorkoutResponse } from "@leveret/contract/Workouts";
import { encodeRecording } from "@leveret/ingest/RecordingCodec";
import { decodePolyline, encodePolyline, nearestSegment, offsetPoint } from "@leveret/models/Route";
import scheduledRunsVector from "../../../packages/contract/vectors/scheduled-runs.json" with { type: "json" };
import { instantiate } from "@leveret/workouts/catalogue/index";
import { plannedTotals } from "@leveret/workouts/Totals";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { compileForRunner } from "../src/plan/compile.ts";
import { addDays } from "../src/time/localDate.ts";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApi, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const OTHER = "other-token";

const LOOP = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

/** Decodes a body and refuses a key that the schema does not name. */
const strict = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  body: unknown,
): Effect.Effect<S["Type"]> =>
  Effect.orDie(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(body));

/** The API with the saved workout `w-1`, a manual critical power of 300 W, and the day of today. */
const openPlannedApi = Effect.gen(function* () {
  const api = yield* openPlanApi;
  const settings = yield* api.call(FULL, "PATCH", "/settings", {
    cpMode: "manual",
    manualCpWatts: 300,
  });
  expect(settings.status).toBe(200);
  const saved = yield* api.call(
    FULL,
    "PUT",
    "/workouts/w-1",
    workoutRequest(repeatWorkout("w-1", 5), null),
  );
  expect(saved.status).toBe(200);
  const listed = yield* api.call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2026-01-01");
  const { today } = yield* strict(ScheduledRunListDocument, listed.body);
  const createRoute = (polyline: string) =>
    Effect.gen(function* () {
      const reply = yield* api.call(FULL, "POST", "/routes", {
        name: "Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline,
      });
      return (yield* strict(RouteResponse, reply.body)).route;
    });
  const schedule = (id: string, date: string, routeId?: string) =>
    Effect.gen(function* () {
      const reply = yield* api.call(
        FULL,
        "PUT",
        `/scheduled-runs/${id}`,
        runRequest(date, null, routeId === undefined ? {} : { routeId }),
      );
      expect(reply.status).toBe(200);
      return (yield* strict(ScheduledRunResponse, reply.body)).run;
    });
  return { ...api, today, createRoute, schedule };
});

const recordingUpload = (runId: string, preparedRunId: string, startedAt: number) =>
  Effect.gen(function* () {
    const seconds = Arr.range(0, 59);
    const constant = (value: number): ReadonlyArray<number> => Arr.map(seconds, () => value);
    const encoded = yield* Effect.orDie(
      encodeRecording({
        header: {
          version: 1,
          runId,
          preparedRunId,
          powerSource: "pod",
          device: "Watch",
          startedAt,
          sampleRateHz: 1,
          columns: ["elapsedSec", "powerW", "heartRateBpm", "speedMps", "distanceM"],
          stepEvents: [],
        },
        samples: {
          elapsedSec: seconds,
          powerW: constant(250),
          heartRateBpm: constant(150),
          speedMps: constant(3),
          cadenceSpm: constant(176),
          altitudeM: constant(10),
          distanceM: Arr.map(seconds, (second) => second * 3),
          lat: constant(52.3),
          lon: constant(4.9),
        },
      }),
    );
    return {
      sha256: encoded.sha256,
      recordingBase64: Buffer.from(encoded.bytes).toString("base64"),
    };
  });

describe("the prepared runs of a scheduled plan", () => {
  it.effect("gives an empty list without a scheduled run", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlannedApi;
      expect((yield* call(WATCH, "GET", "/runs/next")).body).toEqual({ version: 1, runs: [] });
      expect((yield* call(WATCH, "GET", "/prepared-runs")).body).toMatchObject({
        version: 2,
        cpWatts: 300,
        runs: [],
        routes: [],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("gives today and tomorrow in both versions, with one route for two runs", () =>
    Effect.gen(function* () {
      const { call, createRoute, schedule, today } = yield* openPlannedApi;
      const route = yield* createRoute(LOOP);
      yield* schedule("s-1", today, route.id);
      yield* schedule("s-2", addDays(today, 1), route.id);

      const first = yield* call(WATCH, "GET", "/runs/next");
      const version1 = yield* strict(PreparedRuns, first.body);
      expect(Arr.map(version1.runs, (run) => run.id)).toEqual(["sr.s-1.1", "sr.s-2.1"]);

      const second = yield* call(WATCH, "GET", "/prepared-runs");
      const version2 = yield* strict(PreparedRunSet, second.body);
      expect(version2.today).toBe(today);
      expect(version2.routes).toHaveLength(1);
      const hash = version2.routes[0]?.hash;
      expect(version2.runs).toMatchObject([
        { scheduledRunId: "s-1", routeId: route.id, routeHash: hash },
        { scheduledRunId: "s-2", routeId: route.id, routeHash: hash },
      ]);

      const target = { type: "power", minWatts: 300, maxWatts: 300 };
      expect(version1.runs[0]?.steps[0]?.target).toEqual(target);
      expect(version2.runs[0]?.steps[0]?.target).toEqual(target);
    }).pipe(Effect.scoped),
  );

  it.effect("draws a route of 5 000 points with at most 1 500 points", () =>
    Effect.gen(function* () {
      const { call, createRoute, schedule, today } = yield* openPlannedApi;
      const start = { lat: 52.3, lon: 4.9 };
      const source = decodePolyline(
        encodePolyline(
          Arr.map(Arr.range(0, 4999), (index) =>
            offsetPoint(start, index * 10, index % 2 === 0 ? 0 : 12 + (index % 7) * 4),
          ),
        ),
      );
      expect(source).toHaveLength(5000);
      const route = yield* createRoute(encodePolyline(source));
      yield* schedule("s-1", today, route.id);
      const reply = yield* call(WATCH, "GET", "/prepared-runs");
      const { routes } = yield* strict(PreparedRunSet, reply.body);
      const line = decodePolyline(routes[0]?.polyline ?? "");
      expect(line.length).toBeGreaterThan(1);
      expect(line.length).toBeLessThanOrEqual(1500);
      const farthest = Math.max(
        ...Arr.map(source, (point) => nearestSegment(point, line)?.distanceM ?? Infinity),
      );
      expect(farthest).toBeLessThan(60);
    }).pipe(Effect.scoped),
  );
});

describe("the review of a planned run", () => {
  it.effect("links one recording and shows its workout and route", () =>
    Effect.gen(function* () {
      const { call, createRoute, schedule, today } = yield* openPlannedApi;
      const route = yield* createRoute(LOOP);
      yield* schedule("s-1", today, route.id);
      const runId = "0195b6e0-7c00-7000-8000-0000000000d2";
      const startedAt = Date.parse(`${today}T08:00:00Z`);
      const upload = yield* recordingUpload(runId, "sr.s-1.1", startedAt);
      const path = `/runs/${runId}/recording`;
      expect((yield* call(WATCH, "PUT", path, upload)).status).toBe(200);

      const detail = yield* call(FULL, "GET", `/runs/${runId}`);
      expect(yield* strict(RunDetailDocument, detail.body)).toMatchObject({
        run: { scheduledRunId: "s-1" },
        planned: {
          scheduledRunId: "s-1",
          date: today,
          workout: { id: "w-1" },
          route: { id: route.id, name: "Loop", polyline: LOOP },
        },
      });

      const list = yield* call(FULL, "GET", `/scheduled-runs?from=${today}&to=${today}`);
      expect((yield* call(WATCH, "PUT", path, upload)).body).toMatchObject({ deduplicated: true });
      expect((yield* call(FULL, "GET", `/scheduled-runs?from=${today}&to=${today}`)).body).toEqual(
        list.body,
      );

      const secondId = "0195b6e0-7c00-7000-8000-0000000000d3";
      const second = yield* recordingUpload(secondId, "sr.s-1.1", startedAt + 3_600_000);
      expect((yield* call(WATCH, "PUT", `/runs/${secondId}/recording`, second)).status).toBe(200);
      const other = yield* call(FULL, "GET", `/runs/${secondId}`);
      const unplanned = yield* strict(RunDetailDocument, other.body);
      expect(unplanned).not.toHaveProperty("planned");
      expect(unplanned.run).not.toHaveProperty("scheduledRunId");

      // The done run leaves the watch.
      expect((yield* call(WATCH, "GET", "/runs/next")).body).toEqual({ version: 1, runs: [] });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the review of a run without a plan free of a plan", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlannedApi;
      yield* Effect.orDie(recordRun(sql, runInput("run-1", "2026-12-01T08:00:00Z")));
      const { runs } = yield* strict(RunListDocument, (yield* call(FULL, "GET", "/runs")).body);
      expect(runs[0]).toMatchObject({ localDate: "2026-12-01" });
      expect(runs[0]).not.toHaveProperty("scheduledRunId");
    }).pipe(Effect.scoped),
  );
});

describe("the shared vector of scheduled runs", () => {
  it.effect("has the steps, the totals and the template workout of the server", () =>
    Effect.gen(function* () {
      const document = yield* strict(ScheduledRunListDocument, scheduledRunsVector);
      for (const run of document.runs) {
        const { date, source, steps, totals, workout } = run;
        const compiled = yield* compileForRunner(workout, {
          cpWatts: document.cpWatts ?? null,
          runId: run.id,
          date,
        });
        expect(compiled?.steps).toEqual(steps);
        expect(plannedTotals(workout, document.cpWatts ?? null, 10 / 3)).toEqual(totals);
        if (source.type === "template") {
          expect(yield* instantiate(source.templateId, source.values)).toEqual(workout);
        }
      }
    }),
  );
});

describe("the plan endpoints", () => {
  it.effect("gives each template with totals and steps for the runner", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlannedApi;
      const reply = yield* call(FULL, "GET", "/workouts/catalogue");
      const catalogue = yield* strict(WorkoutCatalogueDocument, reply.body);
      expect(catalogue.cpWatts).toBe(300);
      for (const template of catalogue.templates) {
        expect(template.defaultSteps.length, template.id).toBeGreaterThan(0);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("answers 409 to one of two writes from the same revision", () =>
    Effect.gen(function* () {
      const { call, schedule, today } = yield* openPlannedApi;
      yield* schedule("s-1", today);
      const replies = yield* Effect.all(
        [
          call(FULL, "PUT", "/scheduled-runs/s-1", runRequest(addDays(today, 1), 1)),
          call(FULL, "PUT", "/scheduled-runs/s-1", runRequest(addDays(today, 2), 1)),
        ],
        { concurrency: "unbounded" },
      );
      expect(
        Arr.sort(
          Arr.map(replies, (reply) => reply.status),
          Order.Number,
        ),
      ).toEqual([200, 409]);

      const workouts = yield* Effect.all(
        [
          call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 6), 1)),
          call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 7), 1)),
        ],
        { concurrency: "unbounded" },
      );
      expect(
        Arr.sort(
          Arr.map(workouts, (reply) => reply.status),
          Order.Number,
        ),
      ).toEqual([200, 409]);
    }).pipe(Effect.scoped),
  );

  it.effect("moves two runs with one batch, and writes nothing with a stale one", () =>
    Effect.gen(function* () {
      const { call, schedule, today } = yield* openPlannedApi;
      const tomorrow = addDays(today, 1);
      yield* schedule("s-1", today);
      yield* schedule("s-2", tomorrow);
      const operations = [
        { type: "put", id: "s-1", run: runRequest(tomorrow, 1) },
        { type: "put", id: "s-2", run: runRequest(today, 1) },
      ];
      const range = `/scheduled-runs?from=${today}&to=${tomorrow}`;
      expect(
        (yield* call(FULL, "POST", "/scheduled-runs/batch", { operations })).body,
      ).toMatchObject({ runs: [{ date: tomorrow }, { date: today }], deletedIds: [] });

      const before = (yield* call(FULL, "GET", range)).body;
      const stale = [
        { type: "put", id: "s-3", run: runRequest(today, null) },
        { type: "delete", id: "s-1", baseRevision: 1 },
      ];
      expect(
        (yield* call(FULL, "POST", "/scheduled-runs/batch", { operations: stale })).status,
      ).toBe(409);
      expect((yield* call(FULL, "GET", range)).body).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses requests outside the contract with 400 and an absent workout with 404", () =>
    Effect.gen(function* () {
      const { call, today } = yield* openPlannedApi;
      const putRun = (run: unknown) => call(FULL, "PUT", "/scheduled-runs/s-1", run);
      const refusals = [
        call(FULL, "GET", "/scheduled-runs"),
        call(FULL, "GET", "/scheduled-runs?from=2026-02-30&to=2026-03-01"),
        call(FULL, "GET", "/scheduled-runs?from=2026-03-02&to=2026-03-01"),
        call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2027-02-06"),
        call(FULL, "DELETE", "/scheduled-runs/s-1"),
        call(FULL, "DELETE", "/workouts/w-1"),
        putRun({ ...runRequest(today, null), baseRevision: null }),
        call(FULL, "DELETE", "/scheduled-runs/s-1?baseRevision=0"),
        call(FULL, "POST", "/scheduled-runs/batch", { operations: [] }),
        call(FULL, "POST", "/scheduled-runs/batch", {
          operations: Arr.map(Arr.range(1, 201), (index) => ({
            type: "delete",
            id: `s-${index}`,
            baseRevision: 1,
          })),
        }),
        putRun({ ...runRequest(today, null), status: "done" }),
        putRun(runRequest("2026-02-30", null)),
        putRun(runRequest(today, null, { source: { type: "saved", workoutId: "w-none" } })),
        call(
          FULL,
          "PUT",
          `/workouts/${Str.repeat(97)("w")}`,
          workoutRequest(repeatWorkout("w", 1), null),
        ),
        call(FULL, "PUT", "/workouts/w-2", workoutRequest(repeatWorkout("w-1", 1), null)),
      ];
      for (const [index, refusal] of refusals.entries()) {
        expect((yield* refusal).status, `refusal ${index}`).toBe(400);
      }
      expect((yield* call(FULL, "DELETE", "/workouts/w-none?baseRevision=1")).status).toBe(404);
      expect(
        (yield* call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2027-02-05")).status,
      ).toBe(200);
    }).pipe(Effect.scoped),
  );
});

describe("two users", () => {
  it.effect("a user who names the identifiers of another user reaches nothing", () =>
    Effect.gen(function* () {
      const { call, createRoute, schedule, sql, today } = yield* openPlannedApi;
      const route = yield* createRoute(LOOP);
      yield* Effect.orDie(recordRun(sql, runInput("run-1", `${today}T01:00:00Z`)));
      yield* schedule("s-1", today, route.id);
      const range = `/scheduled-runs?from=${today}&to=${today}`;
      const before = (yield* call(FULL, "GET", range)).body;

      expect((yield* call(OTHER, "GET", range)).body).toMatchObject({ runs: [] });
      expect((yield* call(OTHER, "GET", "/workouts")).body).toMatchObject({ workouts: [] });
      expect((yield* call(OTHER, "GET", "/prepared-runs")).body).toMatchObject({
        runs: [],
        routes: [],
      });
      expect((yield* call(OTHER, "GET", "/runs/run-1")).status).toBe(404);

      const own = workoutRequest(repeatWorkout("w-9", 1), null);
      expect((yield* call(OTHER, "PUT", "/workouts/w-9", own)).status).toBe(200);
      const source = { type: "saved", workoutId: "w-9" } as const;
      const refusals = [
        { run: runRequest(today, 1, { source }), status: 409 },
        { run: runRequest(today, null), status: 400 },
        { run: runRequest(today, null, { source, routeId: route.id }), status: 400 },
        {
          run: runRequest(today, null, { source, link: { type: "run", runId: "run-1" } }),
          status: 400,
        },
      ];
      for (const { run, status } of refusals) {
        expect((yield* call(OTHER, "PUT", "/scheduled-runs/s-1", run)).status).toBe(status);
      }
      expect(
        (yield* call(OTHER, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 9), 1)))
          .status,
      ).toBe(409);
      expect((yield* call(OTHER, "DELETE", "/workouts/w-1?baseRevision=1")).status).toBe(404);
      expect((yield* call(OTHER, "DELETE", "/scheduled-runs/s-1?baseRevision=1")).status).toBe(200);

      expect((yield* call(FULL, "GET", range)).body).toEqual(before);
      expect((yield* call(FULL, "GET", "/workouts")).body).toMatchObject({
        workouts: [{ id: "w-1", revision: 1 }],
      });
    }).pipe(Effect.scoped),
  );
});

describe("the settings of the plan", () => {
  it.effect("stores 4 rising zone boundaries and refuses another list", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlannedApi;
      const patch = (body: unknown) => call(FULL, "PATCH", "/settings", body);
      const saved = yield* patch({ zoneBoundariesPct: [70, 82, 94, 105] });
      const { settings } = yield* strict(SettingsDocument, saved.body);
      expect(settings.zoneBoundariesPct).toEqual([70, 82, 94, 105]);
      const refused = [
        [70, 82, 94],
        [70, 94, 82, 105],
        [70, 82, 82, 105],
        [70, 82, 94, 140],
      ];
      for (const zoneBoundariesPct of refused) {
        expect((yield* patch({ zoneBoundariesPct })).status).toBe(400);
      }
      expect((yield* patch({ timeZone: "Mars/Olympus" })).status).toBe(400);
      expect((yield* call(FULL, "GET", "/settings")).body).toEqual(saved.body);
    }).pipe(Effect.scoped),
  );

  it.effect("fills an old run one time with the first time zone", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlannedApi;
      yield* Effect.orDie(recordRun(sql, runInput("run-1", "2026-12-20T23:30:00Z")));
      yield* Effect.orDie(sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL"));
      const patch = call(FULL, "PATCH", "/settings", { timeZone: "Europe/Amsterdam" });
      expect((yield* patch).status).toBe(200);
      const filled = (yield* call(FULL, "GET", "/runs")).body;
      expect(filled).toMatchObject({
        runs: [{ localDate: "2026-12-21", timeZone: "Europe/Amsterdam" }],
      });
      expect((yield* patch).status).toBe(200);
      expect((yield* call(FULL, "GET", "/runs")).body).toEqual(filled);
    }).pipe(Effect.scoped),
  );
});

describe("the export and the deletion counts", () => {
  it.effect("hold the workouts and the scheduled runs", () =>
    Effect.gen(function* () {
      const { call, schedule, today } = yield* openPlannedApi;
      const deleted = yield* call(
        FULL,
        "PUT",
        "/workouts/w-2",
        workoutRequest(repeatWorkout("w-2", 2), null),
      );
      yield* strict(WorkoutResponse, deleted.body);
      yield* call(FULL, "DELETE", "/workouts/w-2?baseRevision=1");
      yield* schedule("s-1", today);

      const exported = yield* call(FULL, "GET", "/account/export");
      expect(yield* strict(AccountExportDocument, exported.body)).toMatchObject({
        workouts: expect.arrayContaining([
          expect.objectContaining({ id: "w-1", deleted: false }),
          expect.objectContaining({ id: "w-2", deleted: true }),
        ]),
        scheduledRuns: [{ id: "s-1", date: today }],
      });
      const deletion = yield* call(FULL, "GET", "/account/deletion");
      expect(yield* strict(AccountDeletionStatus, deletion.body)).toMatchObject({
        counts: { workouts: 1, scheduledRuns: 1 },
      });
    }).pipe(Effect.scoped),
  );
});
