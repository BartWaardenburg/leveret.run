/**
 * A recording of the watch that arrives after a file import of the same
 * activity. ADR 0008 gives one run to both, in each order of the arrivals.
 */
import { RunListDocument, RunTrashDocument } from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { createShoe } from "../src/userStore/entities.ts";
import { commitWatchRecording } from "../src/userStore/runFiles.ts";
import { applyScheduledRuns, listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getRun,
  listRuns,
  recordRun,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";
import { listTrashedRuns, restoreDeletedRun } from "../src/userStore/trash.ts";
import { putWorkout } from "../src/userStore/workouts.ts";
import { fitFile } from "./support/activities.ts";
import {
  openPlanApi,
  openPlanApiWith,
  repeatWorkout,
  runRequest,
  workoutRequest,
} from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { LAP_M, LOOP, prepareRun, searchAll } from "./support/stretches.ts";
import { openMemoryStore } from "./support/userStore.ts";

const [FULL, WATCH] = ["full-token", "watch-token"];
const STARTED_AT = "2026-12-21T07:00:00Z";
const START_MS = Date.parse(STARTED_AT);

/** The FIT file of the activity, and its recording that starts 20 seconds later. */
const imported = (overrides: Partial<RecordRunInput> = {}): RecordRunInput =>
  runInput("import", STARTED_AT, { sourceId: "fit:1", ...overrides });
const recorded = (id = "watch-1", overrides: Partial<RecordRunInput> = {}): RecordRunInput =>
  runInput(id, "2026-12-21T07:00:20Z", { sourceId: `watch:${id}`, ...overrides });

const idsOf = (sql: UserStoreSql) =>
  Effect.map(listRuns(sql), ({ items }) => Arr.map(items, ({ id }) => id));
const trashOf = (sql: UserStoreSql) =>
  Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
    Effect.map(listTrashedRuns(sql, nowMs), ({ items }) => items),
  );
/** Brings the import back from the trash. */
const restoreImport = (sql: UserStoreSql) =>
  Effect.gen(function* () {
    const inTrash = yield* trashOf(sql);
    expect(Arr.map(inTrash, ({ id }) => id)).toEqual(["import"]);
    return yield* restoreDeletedRun(sql, "import", inTrash[0]?.changeSeq ?? 0);
  });

/** Each value that the store computes from its runs. */
const valuesOf = (sql: UserStoreSql) =>
  Effect.all({
    runs: sql.exec("SELECT id, load, load_basis, cp_watts, scheduled_run_id FROM runs"),
    days: sql.exec("SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date"),
    fits: sql.exec("SELECT run_id, leveret_cp_watts, w_prime_joules FROM cp_history"),
    powers: sql.exec("SELECT * FROM run_best_powers ORDER BY duration_sec"),
    efforts: sql.exec("SELECT * FROM best_efforts ORDER BY distance_m"),
    boxes: sql.exec("SELECT * FROM run_boxes ORDER BY run_id"),
    pairs: sql.exec("SELECT run_id, stretch_id, state FROM stretch_matches"),
    attempts: sql.exec(
      "SELECT run_id, start_sec, elapsed_seconds FROM stretch_attempts ORDER BY id",
    ),
  });

/** A store with the workout `w-1` of 5 repeats, planned as `s-1` and `s-2` for the day of the run. */
const openPlanned = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), null), START_MS);
  for (const id of ["s-1", "s-2"]) {
    const run = runRequest("2026-12-21", null);
    yield* applyScheduledRuns(sql, [{ type: "put", id, run }], START_MS);
  }
  return sql;
});

const scheduled = (sql: UserStoreSql, id: string) =>
  Effect.flatMap(listScheduledRuns(sql, null), ({ items }) =>
    Effect.fromOption(Arr.findFirst(items, (run) => run.id === id)),
  );

describe("a recording of the watch after a file import of the same activity", () => {
  it.effect("takes the place of the import, which waits in the trash", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const file = { filename: "run.fit", fitBase64: Base64.encode(fitFile(START_MS, true, 60)) };
      const read = <A>(schema: Schema.Codec<A, unknown>, path: string) =>
        Effect.flatMap(call(FULL, "GET", path), ({ body }) =>
          Effect.orDie(Schema.decodeUnknownEffect(schema)(body)),
        );
      expect((yield* call(FULL, "POST", "/imports/fit", file)).status).toBe(200);
      const [fromFile] = (yield* read(RunListDocument, "/runs")).runs;
      const upload = yield* recordingUpload("watch-1", "sr.none.1", START_MS + 30_000);
      const receipt = yield* call(WATCH, "PUT", "/runs/watch-1/recording", upload);
      expect(receipt).toMatchObject({
        status: 200,
        body: { runId: "watch-1", deduplicated: false },
      });

      const { runs } = yield* read(RunListDocument, "/runs");
      expect(Arr.map(runs, ({ id }) => id)).toEqual(["watch-1"]);
      const { runs: trash } = yield* read(RunTrashDocument, "/trash/runs");
      expect(trash).toMatchObject([{ id: fromFile?.id, daysLeft: 30 }]);
      const again = yield* call(FULL, "POST", "/imports/fit", file);
      expect(again.body).toMatchObject({ runId: "watch-1", deduplicated: true });

      const base = trash[0]?.changeSeq;
      const path = `/trash/runs/${fromFile?.id}/restore?baseChangeSeq=${base}`;
      expect((yield* call(FULL, "POST", path)).status).toBe(200);
      const back = yield* read(RunListDocument, "/runs");
      expect(Arr.map(back.runs, ({ id }) => id)).toEqual(["watch-1", fromFile?.id]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the values of the other order, also to a stretch of an older run", () =>
    Effect.gen(function* () {
      const objects = new Map<string, Uint8Array>();
      const lap = (seed: number) => ({ path: LOOP, noiseM: 3, seed });
      const before = yield* prepareRun(objects, "before", "2026-12-14T07:00:00Z", lap(3));
      const file = { sourceId: "fit:1", strydCpWatts: 290 };
      const { input: fromFile } = yield* prepareRun(objects, "import", STARTED_AT, lap(7), file);
      const watch = { sourceId: "watch:watch-1" };
      const start = "2026-12-21T07:00:05Z";
      const { input: fromWatch } = yield* prepareRun(objects, "watch-1", start, lap(21), watch);
      const { secondAt } = before.track;
      const source = { runId: "before", startSec: secondAt(100), endSec: secondAt(100 + LAP_M) };
      const extent = { distanceM: 1000, elevationGainM: 0, avgGradePct: 0 };
      const open = Effect.gen(function* () {
        const { call, sql } = yield* openPlanApiWith({ objects });
        yield* recordRun(sql, before.input);
        const stretch = { id: "stretch-1", name: "Park lap", ...extent, source };
        expect((yield* call(FULL, "POST", "/stretches", stretch)).status).toBe(200);
        return sql;
      });

      const importFirst = yield* open;
      yield* recordRun(importFirst, fromFile);
      yield* searchAll(importFirst, objects);
      yield* recordWatchRecording(importFirst, fromWatch);
      yield* searchAll(importFirst, objects);
      const uploadFirst = yield* open;
      yield* recordWatchRecording(uploadFirst, fromWatch);
      expect((yield* recordRun(uploadFirst, fromFile)).deduplicated).toBe(true);
      yield* searchAll(uploadFirst, objects);

      const values = yield* valuesOf(importFirst);
      expect(values.attempts).toMatchObject([{ run_id: "before" }, { run_id: "watch-1" }]);
      expect(values).toEqual(yield* valuesOf(uploadFirst));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the values that the runner gave to the import", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const { id: shoeId } = yield* createShoe(sql, "shoe-1", { brand: "Brand", model: "Model" });
      yield* recordRun(sql, imported());
      const values = {
        title: "Tempo with a friend",
        family: "long",
        shoeId,
        effort: 4,
        note: "Cold wind",
        surface: "trail",
      } as const;
      yield* updateRun(sql, "import", { ...values, isRace: true });
      yield* recordWatchRecording(sql, recorded("watch-1", { family: "reps" }));
      const run = yield* getRun(sql, "watch-1");
      expect(run).toMatchObject({ ...values, isRace: true, raceMark: "chosen" });
      // The samples of the recording stay the source of the other values.
      expect(run).toMatchObject({ filename: "watch-1.fit", sampleSha256: "samples-watch-1" });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps its own values where the import has none", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, imported());
      yield* recordWatchRecording(sql, recorded("watch-1", { family: "reps" }));
      expect(yield* getRun(sql, "watch-1")).toMatchObject({
        title: null,
        family: "reps",
        note: null,
        raceMark: "automatic",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("takes the scheduled run that the runner linked to the import", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanned;
      yield* recordRun(sql, imported());
      const link = { type: "run", runId: "import" } as const;
      const run = runRequest("2026-12-21", 1, { link });
      yield* applyScheduledRuns(sql, [{ type: "put", id: "s-1", run }], START_MS);
      yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 6), 1), START_MS);
      const done = yield* scheduled(sql, "s-1");
      const other = yield* scheduled(sql, "s-2");
      expect(done).toMatchObject({ status: "done", runId: "import", workoutRevision: 1 });

      yield* recordWatchRecording(sql, recorded("watch-1", { preparedRunId: "sr.s-2.1" }));
      const moved = yield* scheduled(sql, "s-1");
      expect(moved).toMatchObject({ status: "done", runId: "watch-1", workoutRevision: 1 });
      expect(moved.workout).toEqual(done.workout);
      expect(moved.revision).toBe(done.revision + 1);
      const recording = yield* getRun(sql, "watch-1");
      expect(recording?.scheduledRunId).toBe("s-1");
      expect(moved.changeSeq).toBe(recording?.changeSeq);
      expect(yield* scheduled(sql, "s-2")).toEqual(other);

      expect((yield* restoreImport(sql))?.scheduledRunId).toBeNull();
      expect(yield* scheduled(sql, "s-1")).toEqual(moved);
    }).pipe(Effect.scoped),
  );

  it.effect("completes its own scheduled run when the import has none", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanned;
      yield* recordRun(sql, imported());
      yield* recordWatchRecording(sql, recorded("watch-1", { preparedRunId: "sr.s-2.1" }));
      expect(yield* scheduled(sql, "s-1")).toMatchObject({ status: "planned", revision: 1 });
      expect(yield* scheduled(sql, "s-2")).toMatchObject({ status: "done", runId: "watch-1" });
    }).pipe(Effect.scoped),
  );

  it.effect("takes the place of each import of the activity", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanned;
      // The two files start 70 seconds apart, so they are no duplicates of each other.
      yield* recordRun(sql, imported());
      const late = runInput("late", "2026-12-21T07:01:10Z", { sourceId: "fit:2" });
      yield* recordRun(sql, late);
      for (const [id, runId] of [
        ["s-1", "import"],
        ["s-2", "late"],
      ] as const) {
        const run = runRequest("2026-12-21", 1, { link: { type: "run", runId } });
        yield* applyScheduledRuns(sql, [{ type: "put", id, run }], START_MS);
      }
      yield* updateRun(sql, "import", { note: "From the first file" });
      yield* updateRun(sql, "late", { title: "From the second file" });
      yield* recordWatchRecording(sql, recorded());
      expect(yield* idsOf(sql)).toEqual(["watch-1"]);
      expect(yield* trashOf(sql)).toHaveLength(2);
      const run = yield* getRun(sql, "watch-1");
      expect(run).toMatchObject({ note: "From the first file", title: "From the second file" });
      // A run completes one scheduled run, so the other one is open again.
      expect(run?.scheduledRunId).toBe("s-1");
      expect(yield* scheduled(sql, "s-1")).toMatchObject({ status: "done", runId: "watch-1" });
      expect(yield* scheduled(sql, "s-2")).toMatchObject({ status: "planned" });
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the import when the recording holds only a part of it", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanned;
      yield* recordRun(sql, imported());
      const link = { type: "run", runId: "import" } as const;
      const run = runRequest("2026-12-21", 1, { link });
      yield* applyScheduledRuns(sql, [{ type: "put", id: "s-1", run }], START_MS);
      const part = { durationSec: 600, distanceM: 2000, preparedRunId: "sr.s-1.1" };
      yield* recordWatchRecording(sql, recorded("watch-1", part));
      expect(yield* idsOf(sql)).toEqual(["watch-1", "import"]);
      expect(yield* trashOf(sql)).toEqual([]);
      expect(yield* scheduled(sql, "s-1")).toMatchObject({ status: "done", runId: "import" });
    }).pipe(Effect.scoped),
  );

  it.effect("compares only the part that the runner kept of a trimmed import", () =>
    Effect.gen(function* () {
      // The runner cut the first 10 of the 30 minutes.
      const open = Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        yield* recordRun(sql, imported());
        const run = yield* Effect.fromNullishOr(yield* getRun(sql, "import"));
        const kept = { durationSec: 1200, distanceM: 4000, trimStartSec: 600, trimEndSec: 1800 };
        const update = { ...run, ...kept, bestEfforts: [], powerW: [270] };
        yield* applyRunMetricsUpdate(sql, "import", { ...update, originalDurationSec: 1800 });
        return sql;
      });
      const [stopped, whole] = [yield* open, yield* open];
      // The watch stopped after 20 minutes, so it holds only a half of the 20 minutes.
      const part = { durationSec: 1200, distanceM: 4000 };
      yield* recordWatchRecording(stopped, recorded("watch-1", part));
      expect(yield* idsOf(stopped)).toEqual(["watch-1", "import"]);
      expect(yield* trashOf(stopped)).toEqual([]);
      yield* recordWatchRecording(whole, recorded());
      expect(yield* idsOf(whole)).toEqual(["watch-1"]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    "effort = 99, note = 'Cold wind'",
    "power_source = 'broken'",
    "load_basis = 'broken'",
    "signature_64 = 'broken'",
    "weather_json = 'broken'",
    "original_summary_json = 'broken'",
  ])("leaves an import that does not read, and takes no value of it: %s", (damage) =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordRun(sql, imported({ durationSec: 60, distanceM: 180 }));
      yield* sql.exec(`UPDATE runs SET ${damage}`);
      const upload = yield* recordingUpload("watch-1", "sr.none.1", START_MS);
      expect((yield* call(WATCH, "PUT", "/runs/watch-1/recording", upload)).status).toBe(200);
      expect((yield* call(FULL, "GET", "/runs")).body).toMatchObject({
        runs: [{ id: "watch-1" }],
        unreadableIds: ["import"],
      });
      expect(yield* trashOf(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves another recording of the watch and another activity", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, runInput("later", "2026-12-21T07:01:21Z", { sourceId: "fit:2" }));
      yield* recordWatchRecording(sql, recorded());
      yield* recordWatchRecording(sql, recorded("watch-2"));
      expect(Arr.sort(yield* idsOf(sql), Order.String)).toEqual(["later", "watch-1", "watch-2"]);
      expect(yield* trashOf(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("changes nothing on a repeat, also after a restore of the import", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, imported());
      yield* recordWatchRecording(sql, recorded());
      const first = yield* valuesOf(sql);
      expect((yield* recordWatchRecording(sql, recorded())).status).toBe("deduplicated");
      expect(yield* valuesOf(sql)).toEqual(first);

      yield* restoreImport(sql);
      expect((yield* recordWatchRecording(sql, recorded())).status).toBe("deduplicated");
      expect(yield* idsOf(sql)).toEqual(["watch-1", "import"]);

      yield* deleteRun(sql, "watch-1");
      expect(yield* recordWatchRecording(sql, recorded())).toMatchObject({
        status: "deduplicated",
        deleted: true,
      });
      expect(yield* idsOf(sql)).toEqual(["import"]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the import when the upload fails", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, imported());
      yield* updateRun(sql, "import", { note: "Cold wind" });
      const [run, values] = [yield* getRun(sql, "import"), yield* valuesOf(sql)];
      // An upload whose files the store does not know any more is refused after the write of its run.
      expect((yield* Effect.exit(commitWatchRecording(sql, recorded())))._tag).toBe("Failure");
      expect(yield* getRun(sql, "import")).toEqual(run);
      expect(yield* valuesOf(sql)).toEqual(values);
      expect(yield* trashOf(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
