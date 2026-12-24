/** The trash of deleted runs: what a delete takes away, and what a restore and a purge do. */
import { InternalError } from "@leveret/contract/Errors";
import {
  DeleteRunResponse,
  RestoreRunResponse,
  RunDeleteEffect,
  RunListDocument,
  RunTrashDocument,
} from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DAY_MS } from "../src/time/localDate.ts";
import {
  deleteRun,
  getFitnessReport,
  migrateStore,
  purgeUserStoreData,
  readSnapshot,
  recordRun,
  textOf,
} from "../src/userStore/store.ts";
import { updateSettings } from "../src/userStore/entities.ts";
import { listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { armAlarm, runAlarm, type StoreAlarm, withAlarm } from "../src/userStore/storeAlarm.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { listTrashedRuns, purgeExpiredRuns } from "../src/userStore/trash.ts";
import { RUN_TABLES } from "../src/userStore/trashRows.ts";
import { importRequests } from "./support/activities.ts";
import {
  clockAt,
  openPlanApiWith,
  repeatWorkout,
  runRequest,
  workoutRequest,
} from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { activeFiles } from "./support/trash.ts";
import { openMemoryStore } from "./support/userStore.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const NOW = Date.parse("2026-12-23T09:00:00Z");
const HOUR_MS = 60 * 60 * 1000;

/** A best effort of the run `strong`. */
const strongEffort = (distanceM: number, elapsedSeconds: number) => ({
  distanceM,
  runId: "strong",
  elapsedSeconds,
  date: "2026-12-22",
  avgPower: 300,
  avgHr: 160,
});

/** The API on a clock that the test moves, with 3 runs. `strong` has the best times and powers. */
const openTrash = Effect.gen(function* () {
  const objects = new Map<string, Uint8Array>();
  const state: { nowMs: number; objectDeletesFail: boolean; stuckKey: string | null } = {
    nowMs: NOW,
    objectDeletesFail: false,
    stuckKey: null,
  };
  const api = yield* openPlanApiWith({
    objects,
    middleware: (effect) =>
      Effect.suspend(() => Effect.provideService(effect, Clock.Clock, clockAt(state.nowMs))),
    adapt: (backend) => ({
      ...backend,
      deleteRunObject: (key) =>
        state.objectDeletesFail || key === state.stuckKey
          ? Effect.fail(new InternalError({ message: "R2 is down." }))
          : backend.deleteRunObject(key),
    }),
  });
  const { call, sql } = api;
  const inputs = [
    runInput("first", "2026-12-15T07:00:00Z", { powerSource: "pod" }),
    runInput("strong", "2026-12-22T07:00:00Z", {
      powerSource: "pod",
      bestPowers: Arr.map([120, 300, 600, 900], (durationSec) => ({
        durationSec,
        watts: 300 + 15_000 / durationSec,
      })),
      powerW: Arr.makeBy(1800, () => 300),
      bestEfforts: [strongEffort(1000, 240), strongEffort(5000, 1400)],
    }),
    runInput("last", "2026-12-23T07:00:00Z", { powerSource: "pod" }),
  ];
  for (const input of inputs) {
    yield* Effect.orDie(recordRun(sql, input));
    objects.set(input.originalObjectKey, Uint8Array.of(1));
    objects.set(input.sampleObjectKey, Uint8Array.of(2));
  }
  yield* call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
  yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-22", null));
  const link = { type: "run" as const, runId: "strong" };
  yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-22", 1, { link }));
  yield* call(FULL, "POST", "/stretches", {
    name: "Hill",
    distanceM: 400,
    elevationGainM: 12,
    avgGradePct: 3,
    attempts: Arr.map(["first", "strong"], (runId) => ({
      runId,
      date: "2026-12-22",
      elapsedSeconds: 90,
      averagePowerW: 300,
      averageHeartRateBpm: 160,
    })),
  });
  const read = <A>(schema: Schema.Codec<A, unknown>, path: string): Effect.Effect<A> =>
    Effect.gen(function* () {
      const { body, status } = yield* call(FULL, "GET", path);
      expect(status, path).toBe(200);
      return yield* Effect.orDie(Schema.decodeUnknownEffect(schema)(body));
    });
  const trash = read(RunTrashDocument, "/trash/runs");
  const runIds = Effect.map(read(RunListDocument, "/runs"), ({ runs }) =>
    Arr.map(runs, ({ id }) => id),
  );
  const remove = (runId: string) => call(FULL, "DELETE", `/runs/${runId}`);
  /** Restores the last delete of a run, or the delete with the number `base`. */
  const restore = (runId: string, base?: number) =>
    Effect.gen(function* () {
      const [row] = yield* Effect.orDie(
        sql.exec("SELECT change_seq FROM deleted_runs WHERE id = ?", [runId]),
      );
      const number = base ?? Number(row?.["change_seq"] ?? 0);
      return yield* call(FULL, "POST", `/trash/runs/${runId}/restore?baseChangeSeq=${number}`);
    });
  const revisionOf = Effect.map(
    Effect.orDie(sql.exec("SELECT revision FROM scheduled_runs WHERE id = 's'")),
    ([row]) => Number(row?.["revision"]),
  );
  const purge = call(FULL, "POST", "/trash/runs/purge");
  return { ...api, objects, purge, read, remove, restore, revisionOf, runIds, state, trash };
});

/** The rows that a run is part of, without the change numbers. */
const derivedValues = (sql: UserStoreSql) =>
  Effect.orDie(
    Effect.all({
      fitness: sql.exec(
        "SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date",
      ),
      cp: sql.exec(
        "SELECT run_id, leveret_cp_watts, w_prime_joules FROM cp_history ORDER BY run_id",
      ),
      powers: sql.exec("SELECT * FROM run_best_powers ORDER BY run_id, duration_sec"),
      efforts: sql.exec("SELECT * FROM best_efforts ORDER BY run_id, distance_m"),
      attempts: sql.exec("SELECT run_id, elapsed_seconds FROM stretch_attempts ORDER BY run_id"),
      planned: sql.exec("SELECT id, status, run_id FROM scheduled_runs"),
      runs: sql.exec("SELECT id, load, cp_watts, scheduled_run_id, note FROM runs ORDER BY id"),
    }),
  );

const latestCp = (sql: UserStoreSql): Effect.Effect<number | null> =>
  Effect.map(Effect.orDie(getFitnessReport(sql)), ({ latestCpWatts }) => latestCpWatts);

describe("a deleted run", () => {
  it.effect("leaves each list and each value, and waits in the trash with its files", () =>
    Effect.gen(function* () {
      const { call, objects, remove, runIds, sql, trash } = yield* openTrash;
      const cpBefore = yield* latestCp(sql);
      const purgeAfter = NOW + 30 * DAY_MS;
      // The decoder of an older phone refuses a key that it does not know.
      const { changeSeq } = yield* readSnapshot(sql);
      expect((yield* remove("strong")).body).toEqual({
        version: 1,
        deletedRunId: "strong",
        changeSeq: changeSeq + 1,
      });
      expect(yield* runIds).toEqual(["last", "first"]);
      expect((yield* call(FULL, "GET", "/runs/strong")).status).toBe(404);
      expect((yield* call(FULL, "GET", "/runs/strong/comparison")).status).toBe(404);
      const values = yield* derivedValues(sql);
      expect(yield* latestCp(sql)).toBeLessThan(cpBefore ?? 0);
      expect(Arr.map(values.cp, (row) => row["run_id"])).toEqual(["first", "last"]);
      expect(Arr.map(values.efforts, (row) => row["run_id"])).toEqual(["first", "last"]);
      expect(Arr.map(values.attempts, (row) => row["run_id"])).toEqual(["first"]);
      const day = Arr.filter(values.fitness, (row) => row["date"] === "2026-12-22");
      expect(day).toMatchObject([{ load: 0 }]);
      expect(values.planned).toEqual([{ id: "s", status: "planned", run_id: null }]);
      expect(objects.size).toBe(6);
      expect((yield* trash).runs).toEqual([
        {
          id: "strong",
          filename: "strong.fit",
          startedAt: Date.parse("2026-12-22T07:00:00Z"),
          localDate: "2026-12-22",
          timeZone: "UTC",
          distanceM: 6000,
          durationSec: 1800,
          deletedAt: NOW,
          purgeAfter,
          changeSeq: changeSeq + 1,
          daysLeft: 30,
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("is only for the full session of its own account", () =>
    Effect.gen(function* () {
      const { call, remove, restore, trash } = yield* openTrash;
      yield* remove("strong");
      expect((yield* call("other-token", "GET", "/trash/runs")).body).toMatchObject({ runs: [] });
      const path = "/trash/runs/strong/restore?baseChangeSeq=1";
      expect((yield* call("other-token", "POST", path)).status).toBe(404);
      for (const [method, url] of [
        ["GET", "/trash/runs"],
        ["POST", path],
        ["POST", "/trash/runs/purge"],
        ["GET", "/runs/last/delete-effect"],
      ] as const) {
        expect((yield* call(WATCH, method, url)).status, url).toBe(403);
      }
      expect((yield* trash).runs).toHaveLength(1);
      expect((yield* restore("unknown")).status).toBe(404);
    }).pipe(Effect.scoped),
  );
});

describe("a late request", () => {
  it.effect("does not delete a run again after its restore", () =>
    Effect.gen(function* () {
      const { call, read, remove, restore, runIds, sql } = yield* openTrash;
      const { runs } = yield* read(RunListDocument, "/runs");
      const [seen] = Arr.filter(runs, ({ id }) => id === "strong");
      const path = `/runs/strong?baseChangeSeq=${seen?.changeSeq}`;
      const first = yield* call(FULL, "DELETE", path);
      expect(first.status).toBe(200);
      expect(yield* call(FULL, "DELETE", path)).toEqual(first);
      yield* restore("strong");
      const before = yield* readSnapshot(sql);
      expect((yield* call(FULL, "DELETE", path)).status).toBe(409);
      expect(yield* readSnapshot(sql)).toEqual(before);
      expect(yield* runIds).toContain("strong");
      expect((yield* remove("strong")).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("does not restore a run again after a later delete", () =>
    Effect.gen(function* () {
      const { remove, restore, runIds, trash } = yield* openTrash;
      yield* remove("strong");
      const [first] = (yield* trash).runs;
      expect((yield* restore("strong", first?.changeSeq)).status).toBe(200);
      yield* remove("strong");
      expect((yield* restore("strong", first?.changeSeq)).status).toBe(409);
      expect(yield* runIds).not.toContain("strong");
      const [second] = (yield* trash).runs;
      expect((yield* restore("strong", second?.changeSeq)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("lists a run that was deleted after the clock of the list", () =>
    Effect.gen(function* () {
      const { remove, state, trash } = yield* openTrash;
      state.nowMs = NOW + 1;
      yield* remove("strong");
      state.nowMs = NOW;
      expect((yield* trash).runs).toMatchObject([{ id: "strong", daysLeft: 30 }]);
    }).pipe(Effect.scoped),
  );
});

describe("a restore", () => {
  it.effect("brings back the run and each value of before the delete", () =>
    Effect.gen(function* () {
      const { call, remove, restore, runIds, sql, trash } = yield* openTrash;
      yield* call(FULL, "PATCH", "/runs/strong", { note: "Cold", effort: 4 });
      const before = yield* derivedValues(sql);
      const { changeSeq } = yield* readSnapshot(sql);
      yield* remove("strong");
      expect(yield* derivedValues(sql)).not.toEqual(before);
      const reply = yield* restore("strong");
      expect(reply.status).toBe(200);
      const { run } = yield* Effect.orDie(
        Schema.decodeUnknownEffect(RestoreRunResponse)(reply.body),
      );
      expect(run).toMatchObject({ id: "strong", note: "Cold", effort: 4, scheduledRunId: "s" });
      expect(run.changeSeq).toBeGreaterThan(changeSeq);
      expect(yield* derivedValues(sql)).toEqual(before);
      expect(yield* runIds).toEqual(["last", "strong", "first"]);
      expect((yield* trash).runs).toEqual([]);
      const snapshot = yield* readSnapshot(sql);
      expect(yield* restore("strong")).toEqual(reply);
      expect(yield* readSnapshot(sql)).toEqual(snapshot);
    }).pipe(Effect.scoped),
  );

  it.effect("works again after a second delete", () =>
    Effect.gen(function* () {
      const { remove, restore, sql } = yield* openTrash;
      const before = yield* derivedValues(sql);
      yield* remove("strong");
      yield* restore("strong");
      yield* remove("strong");
      expect((yield* restore("strong")).status).toBe(200);
      expect(yield* derivedValues(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the other run of its scheduled run, and no attempt on a deleted stretch", () =>
    Effect.gen(function* () {
      const { call, remove, restore, sql } = yield* openTrash;
      yield* remove("strong");
      const [planned] = yield* sql.exec("SELECT revision FROM scheduled_runs");
      const link = { type: "run" as const, runId: "last" };
      const request = runRequest("2026-12-22", Number(planned?.["revision"]), { link });
      expect((yield* call(FULL, "PUT", "/scheduled-runs/s", request)).status).toBe(200);
      const [stretch] = yield* sql.exec("SELECT id FROM stretches");
      yield* call(FULL, "DELETE", `/stretches/${textOf(stretch?.["id"])}`);
      const reply = yield* restore("strong");
      expect(reply.status).toBe(200);
      expect(reply.body).not.toHaveProperty("run.scheduledRunId");
      const values = yield* derivedValues(sql);
      expect(values.planned).toEqual([{ id: "s", status: "done", run_id: "last" }]);
      expect(values.attempts).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts with a new import of the same file", () =>
    Effect.gen(function* () {
      const { call, remove, restore, runIds } = yield* openTrash;
      const [fit] = importRequests(Date.parse("2026-12-20T07:00:00Z"));
      const Imported = Schema.Struct({ runId: Schema.String });
      const importFit = Effect.gen(function* () {
        const reply = yield* call(FULL, "POST", "/imports/fit", yield* fit?.body ?? Effect.void);
        return (yield* Effect.orDie(Schema.decodeUnknownEffect(Imported)(reply.body))).runId;
      });
      const runId = yield* importFit;
      yield* remove(runId);
      const again = yield* importFit;
      const ids = yield* runIds;
      expect((yield* restore(runId)).status).toBe(409);
      expect(yield* runIds).toEqual(ids);
      yield* remove(again);
      expect((yield* restore(runId)).status).toBe(200);
      expect(yield* runIds).toContain(runId);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts with a new import of the same activity from another file", () =>
    Effect.gen(function* () {
      const { remove, restore, runIds, sql } = yield* openTrash;
      yield* remove("strong");
      yield* Effect.orDie(recordRun(sql, runInput("twin", "2026-12-22T07:00:30Z")));
      const ids = yield* runIds;
      expect((yield* restore("strong")).status).toBe(409);
      expect(yield* runIds).toEqual(ids);
      yield* remove("twin");
      expect((yield* restore("strong")).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("brings a run back beside a recording that was there before the delete", () =>
    Effect.gen(function* () {
      const { call, remove, restore, runIds } = yield* openTrash;
      const startedAt = Date.parse("2026-12-22T07:00:30Z");
      const upload = yield* recordingUpload("watch-1", "sr.none.1", startedAt);
      expect((yield* call(WATCH, "PUT", "/runs/watch-1/recording", upload)).status).toBe(200);
      yield* remove("strong");
      expect((yield* restore("strong")).status).toBe(200);
      expect(yield* runIds).toEqual(["last", "watch-1", "strong", "first"]);
      yield* remove("strong");
      yield* remove("watch-1");
      expect((yield* restore("strong")).status).toBe(200);
      expect((yield* restore("watch-1")).status).toBe(200);
      expect(yield* runIds).toEqual(["last", "watch-1", "strong", "first"]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a scheduled run open that the runner moved after the delete", () =>
    Effect.gen(function* () {
      const { call, remove, restore, revisionOf, sql } = yield* openTrash;
      yield* remove("strong");
      const moved = runRequest("2026-12-27", yield* revisionOf);
      expect((yield* call(FULL, "PUT", "/scheduled-runs/s", moved)).status).toBe(200);
      const revision = yield* revisionOf;
      const reply = yield* restore("strong");
      expect(reply.status).toBe(200);
      expect(reply.body).not.toHaveProperty("run.scheduledRunId");
      expect((yield* derivedValues(sql)).planned).toEqual([
        { id: "s", status: "planned", run_id: null },
      ]);
      expect(yield* revisionOf).toBe(revision);
    }).pipe(Effect.scoped),
  );

  /**
   * Links the run of today to `last`, edits its workout, and deletes `last`.
   * Gives the scheduled run before the delete and a read of it.
   */
  const releaseToday = Effect.gen(function* () {
    const api = yield* openTrash;
    const { call, remove, sql } = api;
    const link = { type: "run" as const, runId: "last" };
    yield* call(FULL, "PUT", "/scheduled-runs/today", runRequest("2026-12-23", null));
    yield* call(FULL, "PUT", "/scheduled-runs/today", runRequest("2026-12-23", 1, { link }));
    yield* call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 6), 1));
    const today = Effect.map(Effect.orDie(listScheduledRuns(sql, null)), ({ items }) =>
      Arr.filter(items, ({ id }) => id === "today").at(0),
    );
    const done = yield* today;
    expect(done).toMatchObject({ status: "done", runId: "last", workoutRevision: 1 });
    yield* remove("last");
    const planned = yield* today;
    expect(planned).toMatchObject({ status: "planned", workoutRevision: 2 });
    return { ...api, done, planned, today };
  });

  it.effect("gives the run of today the workout again that the runner ran", () =>
    Effect.gen(function* () {
      const { done, planned, restore, today } = yield* releaseToday;
      expect((yield* restore("last")).status).toBe(200);
      const again = yield* today;
      expect(again).toMatchObject({ status: "done", runId: "last", workoutRevision: 1 });
      expect(again?.workout).toEqual(done?.workout);
      expect(again?.workout).not.toEqual(planned?.workout);
      expect(again?.revision).toBe((planned?.revision ?? 0) + 1);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the workout of the run of today that changed after the delete", () =>
    Effect.gen(function* () {
      const { call, restore, today } = yield* releaseToday;
      yield* call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 7), 2));
      const planned = yield* today;
      expect((yield* restore("last")).status).toBe(200);
      expect(yield* today).toEqual(planned);
      expect(planned).toMatchObject({ status: "planned", workoutRevision: 3 });
    }).pipe(Effect.scoped),
  );

  it.effect("links a run again that an older version deleted", () =>
    Effect.gen(function* () {
      const { planned, restore, sql, today } = yield* releaseToday;
      yield* sql.exec(
        `UPDATE deleted_runs SET rows_json = (
           SELECT json_group_array(json(value)) FROM json_each(rows_json)
           WHERE value ->> 'table' <> 'scheduled_runs'
         )`,
      );
      expect((yield* restore("last")).status).toBe(200);
      const again = yield* today;
      expect(again).toMatchObject({ status: "done", runId: "last" });
      expect(again?.workout).toEqual(planned?.workout);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a run without a time zone the zone that the runner chose after the delete", () =>
    Effect.gen(function* () {
      /** The dates and values after the first time zone, with a delete around it or without one. */
      const values = (deletes: boolean) =>
        Effect.gen(function* () {
          const { remove, restore, sql } = yield* openTrash;
          yield* sql.exec("UPDATE runs SET started_at = ? WHERE id = 'strong'", [
            Date.parse("2026-12-21T23:30:00Z"),
          ]);
          yield* sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL");
          if (deletes) {
            yield* remove("strong");
          }
          const { changeSeq } = yield* readSnapshot(sql);
          yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" }, { changeSeq, loads: [] });
          if (deletes) {
            expect((yield* restore("strong")).status).toBe(200);
          }
          return {
            ...(yield* derivedValues(sql)),
            days: yield* sql.exec("SELECT id, time_zone, local_date FROM runs ORDER BY id"),
            cpDays: yield* sql.exec("SELECT run_id, date FROM cp_history ORDER BY run_id"),
            attemptDays: yield* sql.exec(
              "SELECT run_id, date FROM stretch_attempts ORDER BY run_id",
            ),
          };
        });
      const restored = yield* values(true);
      expect(restored).toEqual(yield* values(false));
      expect(restored.days).toContainEqual({
        id: "strong",
        time_zone: "Europe/Amsterdam",
        local_date: "2026-12-22",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a number that JSON does not have", () =>
    Effect.gen(function* () {
      const { sql } = yield* openTrash;
      yield* sql.exec("UPDATE runs SET distance_m = 9e999 WHERE id = 'strong'");
      yield* deleteRun(sql, "strong");
      const listed = yield* listTrashedRuns(sql, NOW);
      expect(listed.unreadableIds).toEqual(["strong"]);
      const [row] = yield* sql.exec("SELECT rows_json FROM deleted_runs");
      expect(row?.["rows_json"]).toContain('"distance_m":{"infinite":"positive"}');
    }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, clockAt(NOW))),
  );
});

describe("the effect of a delete", () => {
  it.effect("tells what the delete changes and writes nothing", () =>
    Effect.gen(function* () {
      const { call, read, remove, sql } = yield* openTrash;
      const before = yield* readSnapshot(sql);
      const values = yield* derivedValues(sql);
      const effect = yield* read(RunDeleteEffect, "/runs/strong/delete-effect");
      expect(yield* readSnapshot(sql)).toEqual(before);
      expect(yield* derivedValues(sql)).toEqual(values);
      const weekLoad = Effect.map(
        sql.exec(
          `SELECT SUM(load) AS load FROM fitness_daily
           WHERE date BETWEEN '2026-12-21' AND '2026-12-27'`,
        ),
        ([row]) => Number(row?.["load"]),
      );
      const loadBefore = yield* weekLoad;
      const cpBefore = yield* latestCp(sql);
      yield* remove("strong");
      const loadAfter = yield* weekLoad;
      expect(loadAfter).toBeLessThan(loadBefore);
      expect(effect).toEqual({
        version: 1,
        runId: "strong",
        trashDays: 30,
        recordDistancesM: [1000, 5000],
        stretchAttempts: 1,
        weekLoad: { before: loadBefore, after: loadAfter },
        criticalPower: {
          before: { watts: cpBefore, powerSource: "pod" },
          after: { watts: yield* latestCp(sql), powerSource: "pod" },
        },
        scheduledRunId: "s",
      });
      expect((yield* call(FULL, "GET", "/runs/strong/delete-effect")).status).toBe(404);
      const small = yield* read(RunDeleteEffect, "/runs/first/delete-effect");
      expect(small.recordDistancesM).toEqual([]);
      expect(small.scheduledRunId).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});

describe("the effect of a delete of the last run with a critical power", () => {
  it.effect("has no critical power after the delete", () =>
    Effect.gen(function* () {
      const { read, remove, sql } = yield* openTrash;
      yield* remove("first");
      yield* remove("last");
      const { criticalPower } = yield* read(RunDeleteEffect, "/runs/strong/delete-effect");
      expect(criticalPower).toEqual({
        before: { watts: yield* latestCp(sql), powerSource: "pod" },
      });
    }).pipe(Effect.scoped),
  );
});

describe("the files of the runs", () => {
  it.effect("are the files of the active runs and of the trash, and no other file", () =>
    Effect.gen(function* () {
      const { objects, remove, sql } = yield* openTrash;
      const before = yield* activeFiles(sql, objects);
      expect(before).toHaveLength(6);
      yield* remove("strong");
      const active = yield* activeFiles(sql, objects);
      expect(active).toHaveLength(4);
      const [trashed] = Arr.difference(before, active);
      objects.delete(trashed ?? "");
      expect((yield* Effect.exit(activeFiles(sql, objects)))._tag).toBe("Failure");
      objects.set(trashed ?? "", Uint8Array.of(1));
      objects.set("stray", Uint8Array.of(1));
      expect((yield* Effect.exit(activeFiles(sql, objects)))._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  );
});

describe("the end of the time in the trash", () => {
  it.effect("removes the run and its files for good, and still refuses a late upload", () =>
    Effect.gen(function* () {
      const { call, objects, purge, remove, restore, runIds, state, trash } = yield* openTrash;
      const upload = yield* recordingUpload("watch-1", "sr.none.1", NOW - DAY_MS);
      const send = call(WATCH, "PUT", "/runs/watch-1/recording", upload);
      expect((yield* send).status).toBe(200);
      const count = objects.size;
      const { body } = yield* remove("watch-1");
      const deleted = yield* Effect.orDie(Schema.decodeUnknownEffect(DeleteRunResponse)(body));
      state.nowMs = NOW + 30 * DAY_MS - 1;
      expect((yield* trash).runs).toMatchObject([{ id: "watch-1", daysLeft: 1 }]);
      expect((yield* purge).body).toEqual({ version: 1, purgedRunIds: [] });
      state.nowMs += 1;
      expect((yield* trash).runs).toEqual([]);
      expect((yield* restore("watch-1")).status).toBe(404);
      expect((yield* purge).body).toEqual({ version: 1, purgedRunIds: ["watch-1"] });
      expect(objects.size).toBe(count - 2);
      expect((yield* restore("watch-1")).status).toBe(404);
      expect((yield* remove("watch-1")).body).toEqual({
        version: 1,
        deletedRunId: "watch-1",
        changeSeq: deleted.changeSeq,
      });
      expect((yield* send).body).toMatchObject({ deduplicated: true });
      expect(yield* runIds).not.toContain("watch-1");
      expect(objects.size).toBe(count - 2);
    }).pipe(Effect.scoped),
  );

  it.effect("tries the files again when the object store does not remove them", () =>
    Effect.gen(function* () {
      const { objects, remove, sql, state } = yield* openTrash;
      yield* remove("strong");
      const end = NOW + 30 * DAY_MS;
      state.objectDeletesFail = true;
      const removeObject = (key: string) =>
        Effect.suspend(() =>
          state.objectDeletesFail
            ? Effect.fail("R2 is down.")
            : Effect.sync(() => objects.delete(key)),
        );
      yield* purgeExpiredRuns(sql, removeObject, end);
      state.objectDeletesFail = false;
      yield* purgeExpiredRuns(sql, removeObject, end + 1);
      expect(objects.size).toBe(6);
      yield* purgeExpiredRuns(sql, removeObject, end + HOUR_MS);
      expect(objects.size).toBe(4);
      expect(yield* sql.exec("SELECT key FROM run_files WHERE state = 'dropped'")).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("removes the other files when the object store keeps one", () =>
    Effect.gen(function* () {
      const { objects, purge, remove, sql, state } = yield* openTrash;
      const [keys] = yield* sql.exec(
        "SELECT original_object_key AS original, sample_object_key AS samples FROM runs WHERE id = 'strong'",
      );
      const [original, samples] = [textOf(keys?.["original"]), textOf(keys?.["samples"])];
      yield* remove("strong");
      const end = NOW + 30 * DAY_MS;
      const waiting = sql.exec("SELECT key, delete_after FROM run_files WHERE state = 'dropped'");
      state.stuckKey = original;
      const removeObject = (key: string) =>
        key === state.stuckKey
          ? Effect.fail("R2 keeps this file.")
          : Effect.sync(() => objects.delete(key));
      yield* purgeExpiredRuns(sql, removeObject, end);
      expect([objects.has(original), objects.has(samples)]).toEqual([true, false]);
      expect(yield* waiting).toEqual([{ key: original, delete_after: end + HOUR_MS }]);
      state.stuckKey = null;
      yield* purgeExpiredRuns(sql, removeObject, end + HOUR_MS);
      expect(objects.has(original)).toBe(false);
      expect(yield* waiting).toEqual([]);

      const last = "SELECT original_object_key AS original FROM runs WHERE id = 'last'";
      state.stuckKey = textOf((yield* sql.exec(last))[0]?.["original"]);
      yield* remove("last");
      state.nowMs = end + HOUR_MS;
      expect((yield* purge).body).toEqual({ version: 1, purgedRunIds: ["last"] });
      expect(objects.size).toBe(3);
      expect(yield* waiting).toMatchObject([{ key: state.stuckKey }]);
    }).pipe(Effect.scoped),
  );

  it.effect("comes with the alarm of the store", () =>
    Effect.gen(function* () {
      const { objects, sql } = yield* openTrash;
      const times: Array<number> = [];
      const alarm: StoreAlarm<never> = {
        get: Effect.sync(() => times.at(-1) ?? null),
        set: (atMs) =>
          Effect.sync(() => {
            times.push(atMs);
          }),
      };
      const at = (nowMs: number) => Effect.provideService(Clock.Clock, clockAt(nowMs));
      yield* sql.exec("DELETE FROM stretch_matches");
      yield* withAlarm(sql, alarm, deleteRun(sql, "strong")).pipe(at(NOW));
      const end = NOW + 30 * DAY_MS;
      expect(times).toEqual([end]);
      times.length = 0;
      const store = {
        read: (key: string) => Effect.sync(() => objects.get(key) ?? null),
        remove: (key: string) => Effect.sync(() => objects.delete(key)),
      };
      yield* runAlarm(sql, alarm, store).pipe(at(end));
      expect(objects.size).toBe(4);
      yield* armAlarm(sql, alarm).pipe(at(end));
      expect(times).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("comes at once with the purge of the account", () =>
    Effect.gen(function* () {
      const { remove, sql } = yield* openTrash;
      yield* remove("strong");
      yield* purgeUserStoreData(sql);
      expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([
        { name: "store_meta" },
      ]);
    }).pipe(Effect.scoped),
  );
});

describe("the store of the trash", () => {
  it.effect("never shows a run that an older version deleted", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql, 18);
      yield* sql.exec(
        "INSERT INTO deleted_runs VALUES ('old', 'hash', 'original', 'samples', 1, 1)",
      );
      expect(yield* listTrashedRuns(sql, 2)).toEqual({ items: [], unreadableIds: [] });
      expect(yield* deleteRun(sql, "old")).toEqual({
        deletedId: "old",
        changeSeq: 1,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the rows of each table that belongs to a run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* readSnapshot(sql);
      const tables = yield* sql.exec(
        `SELECT m.name FROM sqlite_master AS m JOIN pragma_table_info(m.name) AS c
         WHERE m.type = 'table' AND c.name = 'run_id'`,
      );
      // The server computes the predictions and the waiting pairs again. The run
      // itself names its scheduled run.
      const others = new Set([
        "predictions",
        "race_predictions",
        "removed_scheduled_runs",
        "scheduled_runs",
        "stretch_matches",
      ]);
      const own = Arr.filter(
        Arr.map(tables, ({ name }) => textOf(name)),
        (name) => !others.has(name),
      );
      expect(new Set(["runs", ...own])).toEqual(new Set(Arr.map(RUN_TABLES, ({ table }) => table)));
    }).pipe(Effect.scoped),
  );
});
