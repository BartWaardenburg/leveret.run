/** The restore of a scheduled run that the runner deleted. */
import type { ScheduledRunOperation, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createRoute, deleteRoute } from "../src/userStore/entities.ts";
import { generatePlan } from "../src/userStore/generation.ts";
import { openUpload } from "../src/userStore/runFiles.ts";
import { applyScheduledRuns, listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { PlanWriteError, type UserStoreSql } from "../src/userStore/schema.ts";
import {
  deleteRun,
  getRun,
  purgeUserStoreData,
  readSnapshot,
  recordRun,
} from "../src/userStore/store.ts";
import { deleteWorkout, putWorkout } from "../src/userStore/workouts.ts";
import { allRuns, dryRun, generate, NOW, openTrainedStore, TODAY } from "./support/generation.ts";
import { repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const TUESDAY = "2026-12-29";
const WEDNESDAY = "2026-12-30";

const apply = (sql: UserStoreSql, operations: ReadonlyArray<ScheduledRunOperation>, nowMs = NOW) =>
  applyScheduledRuns(sql, operations, nowMs);

const put = (
  sql: UserStoreSql,
  id: string,
  date: string,
  baseRevision: number | null = null,
  change: Parameters<typeof runRequest>[2] = {},
) => apply(sql, [{ type: "put", id, run: runRequest(date, baseRevision, change) }]);

const remove = (sql: UserStoreSql, id: string, baseRevision: number, nowMs = NOW) =>
  apply(sql, [{ type: "delete", id, baseRevision }], nowMs);

const restore = (sql: UserStoreSql, id: string, baseRevision: number, nowMs = NOW) =>
  apply(sql, [{ type: "restore", id, baseRevision }], nowMs);

/** `written`, or the code of the refusal. */
const outcomeOf = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<string> =>
  effect.pipe(
    Effect.match({
      onSuccess: () => "written",
      onFailure: (error) => (Schema.is(PlanWriteError)(error) ? error.code : String(error)),
    }),
  );

const runsOf = (sql: UserStoreSql) =>
  Effect.map(listScheduledRuns(sql, null), ({ items }) => items);

const rowsOf = (sql: UserStoreSql, table: string) =>
  Effect.map(sql.exec(`SELECT * FROM ${table}`), (rows) => rows.length);

/** A store with the saved workout `w-1` and the run `s-1` on Tuesday. */
const openPlannedStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), null), NOW);
  yield* put(sql, "s-1", TUESDAY);
  return sql;
});

/** The first run of the plan after today. */
const nextPlanRun = (runs: ReadonlyArray<StoredScheduledRun>) =>
  Effect.fromNullishOr(
    Arr.filter(runs, ({ date, origin }) => origin === "plan" && date > TODAY).at(0),
  );

const slotOf = (sql: UserStoreSql, id: string) =>
  Effect.map(
    sql.exec("SELECT plan_slot, created_at FROM scheduled_runs WHERE id = ?", [id]),
    ([row]) => row,
  );

describe("a restore of a deleted scheduled run", () => {
  it.effect("brings back a run of the plan with its identifier, its origin and its place", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const run = yield* nextPlanRun(yield* allRuns(sql));
      const slot = yield* slotOf(sql, run.id);
      yield* remove(sql, run.id, run.revision);
      const { runs, deletedIds } = yield* restore(sql, run.id, run.revision, NOW + 5);
      expect(deletedIds).toEqual([]);
      const { changeSeq, revision, updatedAt, ...kept } = run;
      expect(runs[0]).toMatchObject({ ...kept, origin: "plan", locked: false });
      expect(runs[0]?.revision).toBe(revision + 1);
      expect(runs[0]?.updatedAt).toBe(NOW + 5);
      expect(runs[0]?.changeSeq).toBeGreaterThan(changeSeq);
      expect(updatedAt).toBeLessThan(NOW + 5);
      expect(yield* slotOf(sql, run.id)).toEqual(slot);
      // The plan has its run again, so a new generation has nothing to change.
      const next = yield* dryRun(sql);
      expect([next.added, next.changed, next.removed]).toEqual([[], [], []]);
    }),
  );

  it.effect("keeps the lock and the skip of the run", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const run = yield* nextPlanRun(yield* allRuns(sql));
      const { date, id, revision, source } = run;
      yield* apply(sql, [
        {
          type: "put",
          id,
          run: { date, source, status: "skipped", locked: true, baseRevision: revision },
        },
      ]);
      yield* remove(sql, id, revision + 1);
      const { runs } = yield* restore(sql, id, revision + 1);
      expect(runs[0]).toMatchObject({ status: "skipped", locked: true, origin: "plan" });
    }),
  );

  it.effect("conflicts after a generation filled the place of the run", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const run = yield* nextPlanRun(yield* allRuns(sql));
      yield* remove(sql, run.id, run.revision);
      const { applyToken } = yield* dryRun(sql);
      yield* generatePlan(sql, applyToken, NOW);
      const before = yield* allRuns(sql);
      expect(Arr.filter(before, ({ date }) => date === run.date)).toHaveLength(1);
      expect(yield* outcomeOf(restore(sql, run.id, run.revision))).toBe("conflict");
      expect(yield* allRuns(sql)).toEqual(before);
    }),
  );

  it.effect("conflicts when another run came to the day", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* put(sql, "s-2", WEDNESDAY);
      yield* remove(sql, "s-1", 1);
      yield* put(sql, "s-2", TUESDAY, 1);
      const error = yield* Effect.flip(restore(sql, "s-1", 1));
      expect(error).toMatchObject({ code: "conflict" });
      expect(error.message).toContain("took the place");
      yield* put(sql, "s-2", WEDNESDAY, 2);
      expect(yield* outcomeOf(restore(sql, "s-1", 1))).toBe("written");
    }),
  );

  it.effect("brings back one of two runs of a day", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* put(sql, "s-2", TUESDAY);
      yield* remove(sql, "s-1", 1);
      yield* restore(sql, "s-1", 1);
      expect(Arr.map(yield* runsOf(sql), ({ id }) => id)).toEqual(["s-1", "s-2"]);
    }),
  );

  it.effect("changes nothing when it repeats, and does not undo a later delete", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1);
      const first = yield* restore(sql, "s-1", 1);
      const snapshot = yield* readSnapshot(sql);
      expect(yield* restore(sql, "s-1", 1)).toEqual(first);
      expect(yield* readSnapshot(sql)).toEqual(snapshot);
      // A late repeat of the first delete does not remove the restored run.
      expect(yield* outcomeOf(remove(sql, "s-1", 1))).toBe("conflict");
      yield* remove(sql, "s-1", 2);
      expect(yield* outcomeOf(restore(sql, "s-1", 1))).toBe("conflict");
      yield* restore(sql, "s-1", 2);
      expect(yield* runsOf(sql)).toMatchObject([{ id: "s-1", revision: 3 }]);
    }),
  );

  it.effect("changes nothing for a run that nobody deleted, and conflicts for an unknown one", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* put(sql, "s-1", WEDNESDAY, 1);
      expect(yield* outcomeOf(remove(sql, "s-1", 1))).toBe("conflict");
      const { runs } = yield* restore(sql, "s-1", 1);
      expect(runs).toMatchObject([{ id: "s-1", date: WEDNESDAY, revision: 2 }]);
      expect(yield* outcomeOf(restore(sql, "s-none", 1))).toBe("conflict");
    }),
  );

  it.effect("takes a write again after the restore", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1);
      yield* restore(sql, "s-1", 1);
      const { runs } = yield* put(sql, "s-1", WEDNESDAY, 2);
      expect(runs).toMatchObject([{ date: WEDNESDAY, revision: 3 }]);
    }),
  );
});

describe("a restore after a delete of something that the run used", () => {
  it.effect("keeps the own copy of a deleted workout", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      const [before] = yield* runsOf(sql);
      yield* remove(sql, "s-1", 1);
      yield* deleteWorkout(sql, "w-1", 1, NOW);
      yield* restore(sql, "s-1", 1);
      const [after] = yield* runsOf(sql);
      expect(after?.workout).toEqual(before?.workout);
      expect(after?.source).toEqual({ type: "saved", workoutId: "w-1" });
    }),
  );

  it.effect("follows a workout that changed, as each planned run does", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1);
      yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 7), 1), NOW);
      yield* restore(sql, "s-1", 1);
      expect(yield* runsOf(sql)).toMatchObject([
        { workoutRevision: 2, workout: { elements: [{ count: 7 }] } },
      ]);
    }),
  );

  it.effect("plans no route when the route is gone", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      const route = yield* createRoute(sql, "route-1", {
        name: "Loop",
        distanceM: 8000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      });
      yield* put(sql, "s-1", TUESDAY, 1, { routeId: route.id });
      yield* remove(sql, "s-1", 2);
      yield* restore(sql, "s-1", 2);
      expect((yield* runsOf(sql))[0]?.routeId).toBe(route.id);
      yield* remove(sql, "s-1", 3);
      yield* deleteRoute(sql, route.id);
      yield* restore(sql, "s-1", 3);
      expect((yield* runsOf(sql))[0]).not.toHaveProperty("routeId");
    }),
  );

  /** The store with `s-1` done by the recording `run-1`. */
  const openDoneStore = Effect.gen(function* () {
    const sql = yield* openPlannedStore;
    yield* recordRun(sql, runInput("run-1", `${TUESDAY}T07:00:00Z`));
    yield* put(sql, "s-1", TUESDAY, 1, { link: { type: "run", runId: "run-1" } });
    return sql;
  });

  it.effect("links the recorded run again", () =>
    Effect.gen(function* () {
      const sql = yield* openDoneStore;
      yield* remove(sql, "s-1", 2);
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBe(null);
      yield* restore(sql, "s-1", 2);
      expect(yield* runsOf(sql)).toMatchObject([{ status: "done", runId: "run-1" }]);
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBe("s-1");
    }),
  );

  it.effect("is planned again when the recorded run is gone", () =>
    Effect.gen(function* () {
      const sql = yield* openDoneStore;
      yield* remove(sql, "s-1", 2);
      yield* deleteRun(sql, "run-1");
      yield* restore(sql, "s-1", 2);
      const [run] = yield* runsOf(sql);
      expect(run?.status).toBe("planned");
      expect(run).not.toHaveProperty("runId");
    }),
  );

  it.effect("conflicts when the recorded run completed another run", () =>
    Effect.gen(function* () {
      const sql = yield* openDoneStore;
      yield* put(sql, "s-2", WEDNESDAY);
      yield* remove(sql, "s-1", 2);
      yield* put(sql, "s-2", WEDNESDAY, 1, { link: { type: "run", runId: "run-1" } });
      expect(yield* outcomeOf(restore(sql, "s-1", 2))).toBe("conflict");
    }),
  );
});

describe("the deleted run that the store keeps", () => {
  it.effect("stays for 7 days", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1);
      yield* put(sql, "s-2", WEDNESDAY);
      expect(yield* rowsOf(sql, "removed_scheduled_runs")).toBe(1);
      expect(yield* outcomeOf(restore(sql, "s-1", 1, NOW + 7 * DAY_MS))).toBe("conflict");
      yield* apply(
        sql,
        [{ type: "put", id: "s-3", run: runRequest(TUESDAY, null) }],
        NOW + 7 * DAY_MS,
      );
      expect(yield* rowsOf(sql, "removed_scheduled_runs")).toBe(0);
      expect(yield* rowsOf(sql, "deleted_scheduled_runs")).toBe(1);
    }),
  );

  it.effect("also ends with an upload, for a runner who changes no plan", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1, 0);
      yield* sql.exec("UPDATE removed_scheduled_runs SET removed_at = ?", [-8 * DAY_MS]);
      yield* openUpload(sql, []);
      expect(yield* rowsOf(sql, "removed_scheduled_runs")).toBe(0);
    }),
  );

  it.effect("goes with the account", () =>
    Effect.gen(function* () {
      const sql = yield* openPlannedStore;
      yield* remove(sql, "s-1", 1);
      yield* purgeUserStoreData(sql);
      const tables = yield* sql.exec(
        "SELECT name FROM sqlite_master WHERE name LIKE '%scheduled%'",
      );
      expect(tables).toEqual([]);
    }),
  );
});
