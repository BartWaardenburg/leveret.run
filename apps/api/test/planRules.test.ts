import type { ScheduledRunOperation } from "@leveret/contract/ScheduledRuns";
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { TEMPLATES } from "@leveret/workouts/catalogue/index";
import { updateSettings } from "../src/userStore/entities.ts";
import { applyScheduledRuns, listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { PlanWriteError, type UserStoreSql } from "../src/userStore/schema.ts";
import {
  getRun,
  purgeUserStoreData,
  readSnapshot,
  recordRun,
  recordWatchRecording,
} from "../src/userStore/store.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "../src/userStore/workouts.ts";
import { openPlanApi, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const TODAY = "2026-12-21";
const TOMORROW = "2026-12-22";
const FULL = "full-token";
const WATCH = "watch-token";

const refusal = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<string> =>
  effect.pipe(
    Effect.match({
      onSuccess: () => "written",
      onFailure: (error) => (Schema.is(PlanWriteError)(error) ? error.code : String(error)),
    }),
  );

const apply = (sql: UserStoreSql, ...operations: ReadonlyArray<ScheduledRunOperation>) =>
  applyScheduledRuns(sql, operations, NOW);

const create = (id: string, date = TODAY): ScheduledRunOperation => ({
  type: "put",
  id,
  run: runRequest(date, null),
});

const removal = (id: string, baseRevision = 1): ScheduledRunOperation => ({
  type: "delete",
  id,
  baseRevision,
});

const openStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), null), NOW);
  return sql;
});

const step = (end: WorkoutStep["end"], target: WorkoutStep["target"]): WorkoutStep => ({
  type: "step",
  kind: "work",
  name: "Work",
  end,
  target,
});

const steps = (count: number, inner: WorkoutStep, id = "w-2"): Workout => ({
  version: 1,
  id,
  name: "Limits",
  family: "easy",
  elements: [{ type: "repeat", count, steps: [inner] }],
});

const none: WorkoutStep["target"] = { type: "none" };
const seconds = (value: number): WorkoutStep["end"] => ({ type: "seconds", seconds: value });
const meters = (value: number): WorkoutStep["end"] => ({ type: "meters", meters: value });

describe("the identifier of a deleted scheduled run", () => {
  it.effect("is never used again, also in a batch", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      yield* apply(sql, create("s"));
      yield* apply(sql, removal("s"));
      expect(yield* refusal(apply(sql, create("s", TOMORROW)))).toBe("conflict");
      expect(yield* refusal(apply(sql, create("s")))).toBe("conflict");
      expect(yield* refusal(apply(sql, create("s-2"), create("s")))).toBe("conflict");
      expect((yield* listScheduledRuns(sql, null)).items).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("answers a repeat of the delete with the first change number and no write", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      yield* apply(sql, create("s"));
      const first = yield* apply(sql, removal("s"));
      yield* apply(sql, create("later"));
      const before = yield* readSnapshot(sql);
      expect(yield* apply(sql, removal("s"))).toEqual(first);
      expect(yield* readSnapshot(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("links no recording and leaves with the purge", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      yield* apply(sql, create("s"));
      yield* apply(sql, removal("s"));
      yield* refusal(apply(sql, create("s", TOMORROW)));
      yield* recordWatchRecording(
        sql,
        runInput("run-1", `${TODAY}T07:00:00Z`, { preparedRunId: "sr.s.1" }),
      );
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBeNull();
      expect((yield* listScheduledRuns(sql, null)).items).toEqual([]);
      yield* purgeUserStoreData(sql);
      expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([
        { name: "store_meta" },
      ]);
    }).pipe(Effect.scoped),
  );
});

describe("a repeated delete of a saved workout", () => {
  it.effect("does not delete the workout that the runner restored", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      const first = yield* deleteWorkout(sql, "w-1", 1, NOW);
      expect(yield* deleteWorkout(sql, "w-1", 1, NOW + 1)).toEqual(first);
      yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), 2), NOW);
      expect(yield* refusal(deleteWorkout(sql, "w-1", 1, NOW))).toBe("conflict");
      expect((yield* listWorkouts(sql, false)).items).toMatchObject([{ id: "w-1", revision: 3 }]);
    }).pipe(Effect.scoped),
  );
});

describe("a batch that names one identifier two times", () => {
  it.effect("is refused and writes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      const before = yield* readSnapshot(sql);
      const twice: ScheduledRunOperation = {
        type: "put",
        id: "s",
        run: runRequest(TOMORROW, 1),
      };
      expect(yield* refusal(apply(sql, create("s"), twice))).toBe("invalid");
      expect(yield* refusal(apply(sql, create("s"), removal("s")))).toBe("invalid");
      expect(yield* readSnapshot(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

describe("the size of a workout", () => {
  it.effect("refuses 2 x 1e308 seconds with 400 and keeps the schedule readable", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const huge = steps(2, step(seconds(1e308), none));
      const saved = yield* call(FULL, "PUT", "/workouts/w-2", workoutRequest(huge, null));
      expect(saved.status).toBe(400);
      expect((yield* call(FULL, "GET", "/workouts")).body).toMatchObject({ workouts: [] });
    }).pipe(Effect.scoped),
  );

  it.effect("has a limit for a step, for the whole workout and for each target", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const HOUR = 3600;
      const minute = seconds(60);
      const written = [
        steps(2, step(seconds(24 * HOUR), none)),
        steps(2, step(meters(500_000), none)),
        steps(1, step(minute, { type: "percentCp", lowPct: 10, highPct: 500 })),
        steps(1, step(minute, { type: "watts", minWatts: 10, maxWatts: 3000 })),
        steps(
          1,
          step(minute, { type: "paceSecPerKm", minSecondsPerKm: 60, maxSecondsPerKm: 3600 }),
        ),
        steps(1, step(minute, { type: "heartRateBpm", minBpm: 30, maxBpm: 250 })),
      ];
      const refused = [
        steps(1, step(seconds(24 * HOUR + 1), none)),
        steps(1, step(meters(500_001), none)),
        steps(3, step(seconds(16 * HOUR + 1), none)),
        steps(3, step(meters(333_334), none)),
        steps(1, step(minute, { type: "percentCp", lowPct: 9, highPct: 100 })),
        steps(1, step(minute, { type: "percentCp", lowPct: 90, highPct: 501 })),
        steps(1, step(minute, { type: "watts", minWatts: 9, maxWatts: 100 })),
        steps(1, step(minute, { type: "watts", minWatts: 100, maxWatts: 3001 })),
        steps(1, step(minute, { type: "paceSecPerKm", minSecondsPerKm: 59, maxSecondsPerKm: 300 })),
        steps(1, step(minute, { type: "paceSecPerKm", minSecondsPerKm: 60, maxSecondsPerKm: 1e9 })),
        steps(1, step(minute, { type: "heartRateBpm", minBpm: 29, maxBpm: 150 })),
        steps(1, step(minute, { type: "heartRateBpm", minBpm: 100, maxBpm: 251 })),
      ];
      const put = (workout: Workout) =>
        sql.transaction(
          Effect.gen(function* () {
            const outcome = yield* refusal(
              putWorkout(sql, "w-2", workoutRequest(workout, null), NOW),
            );
            yield* sql.exec("DELETE FROM workouts");
            return outcome;
          }),
        );
      yield* listWorkouts(sql, true);
      for (const [index, workout] of written.entries()) {
        expect(yield* put(workout), `written ${index}`).toBe("written");
      }
      for (const [index, workout] of refused.entries()) {
        expect(yield* put(workout), `refused ${index}`).toBe("invalid");
      }
    }).pipe(Effect.scoped),
  );

  it.effect("holds each template with its smallest and largest values", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      for (const template of TEMPLATES) {
        for (const edge of ["min", "max"] as const) {
          const values = Rec.fromEntries(
            Arr.map(template.params, (param): [string, number] => [param.key, param[edge]]),
          );
          const source = { type: "template", templateId: template.id, values } as const;
          const run = runRequest(TODAY, null, { source });
          expect(
            yield* refusal(apply(sql, { type: "put", id: `${template.id}-${edge}`, run })),
          ).toBe("written");
        }
      }
    }).pipe(Effect.scoped),
  );
});

/** The list holds `ids` in any order. */
const sameIds =
  (ids: ReadonlyArray<string>) =>
  (value: unknown): boolean =>
    Arr.isArray(value) && value.length === ids.length && Arr.every(ids, (id) => value.includes(id));

describe("a bad stored row", () => {
  it.effect("leaves the other rows in each list and in the prepared runs", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* call(FULL, "PATCH", "/settings", { cpMode: "manual", manualCpWatts: 300 });
      const listed = yield* call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2026-01-01");
      const { today } = yield* Effect.orDie(
        Schema.decodeUnknownEffect(Schema.Struct({ today: Schema.String }))(listed.body),
      );
      const route = yield* call(FULL, "POST", "/routes", {
        name: "Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      });
      const { route: stored } = yield* Effect.orDie(
        Schema.decodeUnknownEffect(Schema.Struct({ route: Schema.Struct({ id: Schema.String }) }))(
          route.body,
        ),
      );
      for (const id of ["w-1", "w-huge", "w-text"]) {
        const body = workoutRequest(repeatWorkout(id, 2), null);
        expect((yield* call(FULL, "PUT", `/workouts/${id}`, body)).status).toBe(200);
      }
      for (const id of ["good", "huge", "many", "text", "date", "route"]) {
        const body = runRequest(today, null, id === "route" ? { routeId: stored.id } : {});
        expect((yield* call(FULL, "PUT", `/scheduled-runs/${id}`, body)).status).toBe(200);
      }
      const huge = yield* Effect.orDie(
        Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
          steps(2, step(seconds(1e308), none), "w-huge"),
        ),
      );
      const long = repeatWorkout("w-1", 60);
      const many = yield* Effect.orDie(
        Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))({
          ...long,
          elements: [...long.elements, ...long.elements],
        }),
      );
      yield* Effect.orDie(
        Effect.all([
          sql.exec("UPDATE workouts SET document = ? WHERE id = 'w-huge'", [huge]),
          sql.exec("UPDATE workouts SET document = '{' WHERE id = 'w-text'"),
          sql.exec("UPDATE scheduled_runs SET workout_json = ? WHERE id = 'huge'", [huge]),
          sql.exec("UPDATE scheduled_runs SET workout_json = ? WHERE id = 'many'", [many]),
          sql.exec("UPDATE scheduled_runs SET workout_json = '{' WHERE id = 'text'"),
          sql.exec("UPDATE scheduled_runs SET source_json = '{}' WHERE id = 'date'"),
          sql.exec("UPDATE routes SET name = ''"),
        ]),
      );

      const reads = [
        {
          token: FULL,
          path: "/workouts",
          part: { unreadableIds: expect.toSatisfy(sameIds(["w-text"])) },
        },
        {
          token: FULL,
          path: `/scheduled-runs?from=${today}&to=${today}`,
          part: {
            runs: [{ id: "good" }, { id: "route" }],
            unreadableIds: expect.toSatisfy(sameIds(["date", "huge", "many", "text"])),
          },
        },
        {
          token: WATCH,
          path: "/runs/next",
          part: { runs: [{ id: "sr.good.1" }, { id: "sr.route.1" }] },
        },
        {
          token: WATCH,
          path: "/prepared-runs",
          part: {
            routes: [],
            unreadableIds: expect.toSatisfy(sameIds(["date", "huge", "many", "text"])),
          },
        },
      ];
      for (const { part, path, token } of reads) {
        const reply = yield* call(token, "GET", path);
        expect(reply.status, path).toBe(200);
        expect(reply.body, path).toMatchObject(part);
      }
      // An installed client refuses version 1 with a key that it does not know.
      const first = yield* call(WATCH, "GET", "/runs/next");
      expect(first.body).toEqual({ version: 1, runs: expect.any(Array) });
      const { body } = yield* call(FULL, "GET", "/workouts");
      expect(body).toMatchObject({
        workouts: expect.arrayContaining([expect.objectContaining({ id: "w-1" })]),
      });
      const { runs } = yield* Effect.orDie(
        Schema.decodeUnknownEffect(
          Schema.Struct({ runs: Schema.Array(Schema.Struct({ scheduledRunId: Schema.String })) }),
        )((yield* call(WATCH, "GET", "/prepared-runs")).body),
      );
      expect(Arr.map(runs, (run) => run.scheduledRunId)).toEqual(
        expect.arrayContaining(["good", "route"]),
      );
    }).pipe(Effect.scoped),
  );
});

describe("a write whose response cannot be built", () => {
  it.effect("stores nothing", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      const workout = workoutRequest(repeatWorkout("w-1", 2), null);
      expect((yield* call(FULL, "PUT", "/workouts/w-1", workout)).status).toBe(200);
      yield* Effect.orDie(updateSettings(sql, { tempUnit: "c" }));
      yield* Effect.orDie(sql.exec("UPDATE user_settings SET zone_boundaries_pct = 'broken'"));
      const reply = yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest(TODAY, null));
      expect(reply.status).toBe(500);
      expect(yield* Effect.orDie(sql.exec("SELECT id FROM scheduled_runs"))).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("the zone of a new run", () => {
  it.effect("is stored for UTC also, so a later zone moves no run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, runInput("first", "2026-12-18T23:30:00Z"));
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* updateSettings(sql, { timeZone: "UTC" });
      yield* recordRun(sql, runInput("second", "2026-12-20T23:30:00Z"));
      expect(yield* sql.exec("SELECT id, time_zone, local_date FROM runs ORDER BY id")).toEqual([
        { id: "first", time_zone: "UTC", local_date: "2026-12-18" },
        { id: "second", time_zone: "UTC", local_date: "2026-12-20" },
      ]);
      const before = yield* getRun(sql, "second");
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      expect(yield* getRun(sql, "second")).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

describe("a saved workout whose stored row does not decode", () => {
  it.effect("takes a delete of its revision, and refuses each other write with a reason", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      const put = (base: number | null) =>
        call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 3), base));
      expect((yield* put(null)).status).toBe(200);
      yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-21", null));
      yield* Effect.orDie(sql.exec("UPDATE workouts SET document = '{'"));
      expect((yield* call(FULL, "GET", "/workouts")).body).toMatchObject({
        workouts: [],
        unreadableIds: ["w-1"],
      });

      const change = yield* put(1);
      expect(change.status).toBe(400);
      expect(change.body).toMatchObject({ message: expect.stringContaining("revision 1") });
      const schedule = yield* call(
        FULL,
        "PUT",
        "/scheduled-runs/new",
        runRequest("2026-12-22", null),
      );
      expect(schedule.status).toBe(400);
      expect(schedule.body).toMatchObject({ message: expect.stringContaining("w-1") });
      // A planned run keeps its own copy of the workout, so it can still move.
      const move = yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-23", 1));
      expect(move.status).toBe(200);

      const stale = yield* call(FULL, "DELETE", "/workouts/w-1?baseRevision=2");
      expect(stale.status).toBe(409);
      const first = yield* call(FULL, "DELETE", "/workouts/w-1?baseRevision=1");
      expect(first).toMatchObject({ status: 200, body: { deletedWorkoutId: "w-1" } });
      expect(yield* call(FULL, "DELETE", "/workouts/w-1?baseRevision=1")).toEqual(first);
      expect((yield* call(FULL, "GET", "/workouts")).body).not.toHaveProperty("unreadableIds");
      expect((yield* put(2)).status).toBe(400);
    }).pipe(Effect.scoped),
  );
});

describe("a scheduled run whose stored row does not decode", () => {
  const CORRUPT = [
    ["snapshot", "UPDATE scheduled_runs SET workout_json = '{' WHERE id = 's'"],
    ["source", "UPDATE scheduled_runs SET source_json = '{}' WHERE id = 's'"],
  ];

  for (const [name = "", statement = ""] of CORRUPT) {
    it.effect(
      `with a corrupt ${name} takes a delete of its revision, and refuses a stale delete and a change`,
      () =>
        Effect.gen(function* () {
          const { call, sql } = yield* openPlanApi;
          yield* call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
          yield* Effect.orDie(recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z")));
          const link = { type: "run" as const, runId: "run-1" };
          yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-21", null, { link }));
          yield* Effect.orDie(sql.exec(statement));

          const change = yield* call(
            FULL,
            "PUT",
            "/scheduled-runs/s",
            runRequest("2026-12-22", 1, { link }),
          );
          expect(change.status).toBe(400);
          // The answer names the revision, because no list shows this row.
          expect(change.body).toMatchObject({ message: expect.stringContaining("revision 1") });

          const stale = yield* call(FULL, "DELETE", "/scheduled-runs/s?baseRevision=7");
          expect(stale.status).toBe(409);
          expect(yield* Effect.orDie(sql.exec("SELECT id FROM scheduled_runs"))).toHaveLength(1);

          const removed = yield* call(FULL, "DELETE", "/scheduled-runs/s?baseRevision=1");
          expect(removed.status).toBe(200);
          expect(yield* Effect.orDie(sql.exec("SELECT id FROM scheduled_runs"))).toEqual([]);
          expect(yield* Effect.orDie(sql.exec("SELECT scheduled_run_id FROM runs"))).toEqual([
            { scheduled_run_id: null },
          ]);
          expect(yield* call(FULL, "DELETE", "/scheduled-runs/s?baseRevision=1")).toEqual(removed);
        }).pipe(Effect.scoped),
    );
  }
});
