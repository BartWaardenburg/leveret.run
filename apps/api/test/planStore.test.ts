import type { ScheduledRunOperation, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { preparedRunSet, preparedRunsV1 } from "../src/plan/prepared.ts";
import { createRoute, deleteRoute, updateSettings } from "../src/userStore/entities.ts";
import {
  applyScheduledRuns,
  getPlannedForRun,
  getPreparedSource,
  listScheduledRuns,
} from "../src/userStore/scheduledRuns.ts";
import { PlanWriteError, type UserStoreSql } from "../src/userStore/schema.ts";
import {
  deleteRun,
  getRun,
  listRuns,
  readSnapshot,
  recordRun,
  recordWatchRecording,
} from "../src/userStore/store.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "../src/userStore/workouts.ts";
import { clockAt, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const YESTERDAY = "2026-12-20";
const TODAY = "2026-12-21";
const TOMORROW = "2026-12-22";

const put = (sql: UserStoreSql, id: string, run: ReturnType<typeof runRequest>, nowMs = NOW) =>
  Effect.map(applyScheduledRuns(sql, [{ type: "put", id, run }], nowMs), (result) => result.runs);

const remove = (sql: UserStoreSql, id: string, baseRevision: number) =>
  applyScheduledRuns(sql, [{ type: "delete", id, baseRevision }], NOW);

/** The code of the refusal, or the other outcome. */
const refusal = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<string> =>
  effect.pipe(
    Effect.match({
      onSuccess: () => "written",
      onFailure: (error) => (Schema.is(PlanWriteError)(error) ? error.code : String(error)),
    }),
  );

const changeSeqOf = (sql: UserStoreSql) =>
  Effect.map(readSnapshot(sql), (snapshot) => snapshot.changeSeq);

const only = (sql: UserStoreSql, id: string) =>
  Effect.map(listScheduledRuns(sql, null), ({ items }): StoredScheduledRun | undefined =>
    Arr.filter(items, (run) => run.id === id).at(0),
  );

/** A store with the saved workout `w-1` of 5 repeats. */
const openPlanStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), null), NOW);
  return sql;
});

const countOf = (run: StoredScheduledRun | undefined): number | undefined => {
  const element = run?.workout.elements[0];
  return element?.type === "repeat" ? element.count : undefined;
};

describe("the write rules of a scheduled run", () => {
  it.effect("rule 1: creates with revision 1", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      const [run] = yield* put(sql, "s-1", runRequest(TOMORROW, null));
      expect(run).toMatchObject({ id: "s-1", revision: 1, status: "planned", workoutRevision: 1 });
    }),
  );

  it.effect("rule 2: a create that repeats 3 times gives one row and one revision", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      const answers = yield* Effect.forEach([1, 2, 3], () =>
        put(sql, "s-1", runRequest(TOMORROW, null)),
      );
      const changeSeq = yield* changeSeqOf(sql);
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
      expect(answers[0]?.[0]?.changeSeq).toBe(changeSeq);
      expect((yield* listScheduledRuns(sql, null)).items).toHaveLength(1);
    }),
  );

  it.effect("rule 3: a create on a row with other content conflicts", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      expect(yield* refusal(put(sql, "s-1", runRequest(TODAY, null)))).toBe("conflict");
    }),
  );

  it.effect("rule 4: a change from the stored revision adds one", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      const [run] = yield* put(sql, "s-1", runRequest(TODAY, 1));
      expect(run).toMatchObject({ date: TODAY, revision: 2 });
    }),
  );

  it.effect("rule 5: the same content from the stored revision changes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      const before = yield* changeSeqOf(sql);
      const [run] = yield* put(sql, "s-1", runRequest(TOMORROW, 1));
      expect(run?.revision).toBe(1);
      expect(yield* changeSeqOf(sql)).toBe(before);
    }),
  );

  it.effect("rule 6: a stale write conflicts, and a repeat of a write that landed does not", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      yield* put(sql, "s-1", runRequest(TODAY, 1));
      const [repeated] = yield* put(sql, "s-1", runRequest(TODAY, 1));
      expect(repeated?.revision).toBe(2);
      expect(yield* refusal(put(sql, "s-1", runRequest("2026-12-24", 1)))).toBe("conflict");
      expect(yield* refusal(put(sql, "s-none", runRequest(TODAY, 1)))).toBe("conflict");
      expect(yield* refusal(remove(sql, "s-1", 1))).toBe("conflict");
    }),
  );

  it.effect("rule 7: a batch with one stale or invalid operation writes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      const before = (yield* listScheduledRuns(sql, null)).items;
      const changeSeq = yield* changeSeqOf(sql);
      const good: ScheduledRunOperation = {
        type: "put",
        id: "s-2",
        run: runRequest(TODAY, null),
      };
      const stale: ScheduledRunOperation = { type: "delete", id: "s-1", baseRevision: 9 };
      const later: ScheduledRunOperation = {
        type: "put",
        id: "s-9",
        run: runRequest(TODAY, 8),
      };
      const error = yield* Effect.flip(applyScheduledRuns(sql, [good, stale, later], NOW));
      expect(error).toMatchObject({ code: "conflict" });
      expect(error.message).toContain("s-1");
      const invalid: ScheduledRunOperation = {
        type: "put",
        id: "s-3",
        run: runRequest("2026-02-30", null),
      };
      expect(yield* refusal(applyScheduledRuns(sql, [good, invalid], NOW))).toBe("invalid");
      expect((yield* listScheduledRuns(sql, null)).items).toEqual(before);
      expect(yield* changeSeqOf(sql)).toBe(changeSeq);
    }),
  );

  it.effect("swaps two days in one batch and gives each final state one time", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* put(sql, "s-2", runRequest(TOMORROW, null));
      const swap: ReadonlyArray<ScheduledRunOperation> = [
        { type: "put", id: "s-1", run: runRequest(TOMORROW, 1) },
        { type: "put", id: "s-2", run: runRequest(TODAY, 1) },
      ];
      const result = yield* applyScheduledRuns(sql, swap, NOW);
      expect(Arr.map(result.runs, (run) => [run.id, run.date, run.revision])).toEqual([
        ["s-1", TOMORROW, 2],
        ["s-2", TODAY, 2],
      ]);
      expect(yield* applyScheduledRuns(sql, swap, NOW)).toEqual(result);

      const mixed = yield* applyScheduledRuns(
        sql,
        [
          { type: "put", id: "s-3", run: runRequest(TODAY, null) },
          { type: "delete", id: "s-1", baseRevision: 2 },
        ],
        NOW,
      );
      expect(Arr.map(mixed.runs, (run) => [run.id, run.revision])).toEqual([["s-3", 1]]);
      expect(mixed.deletedIds).toEqual(["s-1"]);
    }),
  );

  it.effect("deletes one time and answers a repeat without a write", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      const first = yield* remove(sql, "s-1", 1);
      expect(yield* remove(sql, "s-1", 1)).toEqual(first);
      expect((yield* listScheduledRuns(sql, null)).items).toEqual([]);
    }),
  );

  it.effect("refuses a source, a route and a run that do not exist", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      const requests = [
        runRequest(TODAY, null, { source: { type: "saved", workoutId: "w-none" } }),
        runRequest(TODAY, null, {
          source: { type: "template", templateId: "none", values: {} },
        }),
        runRequest(TODAY, null, {
          source: { type: "template", templateId: "reps-threshold", values: { count: 999 } },
        }),
        runRequest(TODAY, null, { routeId: "route_none" }),
        runRequest(TODAY, null, { link: { type: "run", runId: "run-none" } }),
      ];
      for (const request of requests) {
        expect(yield* refusal(put(sql, "s-1", request))).toBe("invalid");
      }
      yield* deleteWorkout(sql, "w-1", 1, NOW);
      expect(yield* refusal(put(sql, "s-1", runRequest(TODAY, null)))).toBe("invalid");
    }),
  );
});

describe("the write rules of a saved workout", () => {
  it.effect("creates, repeats, changes and refuses like a scheduled run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const five = repeatWorkout("w-1", 5);
      const six = repeatWorkout("w-1", 6);
      const created = yield* putWorkout(sql, "w-1", workoutRequest(five, null), NOW);
      expect(created.workout.revision).toBe(1);
      const repeated = yield* putWorkout(sql, "w-1", workoutRequest(five, null), NOW + 1);
      expect(repeated.workout).toEqual(created.workout);
      expect(yield* refusal(putWorkout(sql, "w-1", workoutRequest(six, null), NOW))).toBe(
        "conflict",
      );
      const changed = yield* putWorkout(sql, "w-1", workoutRequest(six, 1), NOW);
      expect(changed.workout.revision).toBe(2);
      const retried = yield* putWorkout(sql, "w-1", workoutRequest(six, 1), NOW);
      expect(retried.workout).toEqual(changed.workout);
      expect(yield* refusal(putWorkout(sql, "w-1", workoutRequest(five, 1), NOW))).toBe("conflict");
      expect((yield* listWorkouts(sql, true)).items).toHaveLength(1);
    }),
  );

  it.effect("stores the automatic name, or keeps the name of the request", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const workout = repeatWorkout("w-1", 7, "5 x 4 min threshold");
      const auto = yield* putWorkout(sql, "w-1", workoutRequest(workout, null, true), NOW);
      expect(auto.workout.workout.name).toBe("7 x 4 min threshold");
      const typed = yield* putWorkout(sql, "w-1", workoutRequest(workout, 1, false), NOW);
      expect(typed.workout.workout.name).toBe("5 x 4 min threshold");
    }),
  );

  it.effect("deletes softly, repeats the answer, and restores from the stored revision", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TOMORROW, null));
      const deleted = yield* deleteWorkout(sql, "w-1", 1, NOW);
      expect(yield* deleteWorkout(sql, "w-1", 1, NOW + 1)).toEqual(deleted);
      expect(yield* deleteWorkout(sql, "w-none", 1, NOW)).toBeNull();
      expect((yield* listWorkouts(sql, false)).items).toEqual([]);
      expect((yield* listWorkouts(sql, true)).items).toMatchObject([
        { deleted: true, revision: 2 },
      ]);

      // The scheduled run keeps its snapshot, also when it moves.
      const [moved] = yield* put(sql, "s-1", runRequest(TODAY, 1));
      expect(countOf(moved)).toBe(5);

      const five = repeatWorkout("w-1", 5);
      expect(yield* refusal(putWorkout(sql, "w-1", workoutRequest(five, null), NOW))).toBe(
        "conflict",
      );
      expect(yield* refusal(putWorkout(sql, "w-1", workoutRequest(five, 1), NOW))).toBe("conflict");
      const restored = yield* putWorkout(sql, "w-1", workoutRequest(five, 2), NOW);
      expect(restored.workout).toMatchObject({ deleted: false, revision: 3 });
    }),
  );

  it.effect("refuses a workout above a limit or with a step that does not compile", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const base = repeatWorkout("w-1", 5);
      const [repeat] = base.elements;
      const refused = [
        repeatWorkout("w-2", 5),
        { ...base, name: Str.repeat(81)("n") },
        { ...base, elements: Array.from({ length: 51 }, () => repeat) },
        { ...base, elements: [...repeatWorkout("w-1", 100).elements, ...base.elements] },
        { ...base, elements: [] },
      ];
      for (const workout of refused) {
        const elements = Arr.filter(workout.elements, (element) => element !== undefined);
        const request = workoutRequest({ ...workout, elements }, null);
        expect(yield* refusal(putWorkout(sql, "w-1", request, NOW))).toBe("invalid");
      }
      const long = repeatWorkout("w-1", 1);
      const step = long.elements[0];
      const names = step?.type === "repeat" ? step.steps : [];
      const wide = Arr.map(names, (inner) => ({ ...inner, name: Str.repeat(20_000)("x") }));
      expect(
        yield* refusal(
          putWorkout(sql, "w-1", workoutRequest({ ...long, elements: wide }, null), NOW),
        ),
      ).toBe("invalid");
      expect((yield* listWorkouts(sql, true)).items).toEqual([]);
    }),
  );

  it.effect("holds 500 workouts and counts no deleted one", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* Effect.forEach(Arr.range(1, 500), (index) =>
        putWorkout(sql, `w-${index}`, workoutRequest(repeatWorkout(`w-${index}`, 1), null), NOW),
      );
      const next = workoutRequest(repeatWorkout("w-501", 1), null);
      expect(yield* refusal(putWorkout(sql, "w-501", next, NOW))).toBe("invalid");
      yield* deleteWorkout(sql, "w-1", 1, NOW);
      expect(yield* refusal(putWorkout(sql, "w-501", next, NOW))).toBe("written");
      const restore = workoutRequest(repeatWorkout("w-1", 1), 2);
      expect(yield* refusal(putWorkout(sql, "w-1", restore, NOW))).toBe("invalid");
    }),
  );
});

describe("an edit of a saved workout", () => {
  it.effect("reaches a planned run of today and later, and no other run", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* put(sql, "past", runRequest(YESTERDAY, null));
      yield* put(sql, "today", runRequest(TODAY, null));
      yield* put(sql, "tomorrow", runRequest(TOMORROW, null));
      yield* put(sql, "skipped", runRequest(TOMORROW, null, { status: "skipped" }));
      yield* put(sql, "done", runRequest(TODAY, null, { link: { type: "run", runId: "run-1" } }));
      const edited = yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 6), 1), NOW);
      expect(Arr.fromIterable(edited.updatedScheduledRunIds).sort()).toEqual(["today", "tomorrow"]);
      const runs = (yield* listScheduledRuns(sql, null)).items;
      expect(Arr.map(runs, (run) => [run.id, countOf(run), run.revision])).toEqual([
        ["past", 5, 1],
        ["done", 5, 1],
        ["today", 6, 2],
        ["skipped", 5, 1],
        ["tomorrow", 6, 2],
      ]);

      // A skipped run and a run of the past take the current workout when the runner plans them again.
      const [planned] = yield* put(sql, "skipped", runRequest(TOMORROW, 1));
      expect(planned).toMatchObject({ workoutRevision: 2 });
      const [stillPast] = yield* put(sql, "past", runRequest("2026-12-19", 1));
      expect(countOf(stillPast)).toBe(5);
      const [moved] = yield* put(sql, "past", runRequest(TOMORROW, 2));
      expect(countOf(moved)).toBe(6);
    }),
  );

  it.effect("uses the day of the runner at midnight", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* put(sql, "monday", runRequest(TODAY, null));
      // 23:30 UTC on Monday is 00:30 on Tuesday in Amsterdam.
      const edited = yield* putWorkout(
        sql,
        "w-1",
        workoutRequest(repeatWorkout("w-1", 6), 1),
        Date.parse("2026-12-21T23:30:00Z"),
      );
      expect(edited.updatedScheduledRunIds).toEqual([]);
    }),
  );
});

describe("the link of a recording to its scheduled run", () => {
  const recording = (id: string, preparedRunId: string | null, startedAt = `${TODAY}T07:00:00Z`) =>
    runInput(id, startedAt, { sourceId: `watch:${id}`, preparedRunId });

  it.effect("links the first recording and nothing after it", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      const first = recording("run-1", "sr.s-1.1");
      yield* recordWatchRecording(sql, first);
      const linked = yield* only(sql, "s-1");
      expect(linked).toMatchObject({ status: "done", runId: "run-1", revision: 2 });
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBe("s-1");

      const changeSeq = yield* changeSeqOf(sql);
      expect((yield* recordWatchRecording(sql, first)).status).toBe("deduplicated");
      expect(yield* only(sql, "s-1")).toEqual(linked);
      expect(yield* changeSeqOf(sql)).toBe(changeSeq);

      yield* recordWatchRecording(sql, recording("run-2", "sr.s-1.2"));
      expect(yield* only(sql, "s-1")).toEqual(linked);
      expect((yield* getRun(sql, "run-2"))?.scheduledRunId).toBeNull();
    }),
  );

  it.effect("links after an edit, a move or a skip while the watch ran", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 6), 1), NOW);
      yield* put(sql, "s-1", runRequest(TOMORROW, 2));
      yield* put(sql, "s-1", runRequest(TOMORROW, 3, { status: "skipped" }));
      yield* recordWatchRecording(sql, recording("run-1", "sr.s-1.1"));
      expect(yield* only(sql, "s-1")).toMatchObject({
        status: "done",
        runId: "run-1",
        date: TOMORROW,
        revision: 5,
      });
    }),
  );

  it.effect("links nothing for another identifier or a deleted scheduled run", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* remove(sql, "s-1", 1);
      yield* put(sql, "s.2", runRequest(TODAY, null));
      const identifiers = ["sr.s-1.1", "threshold-5x4m-2026-12-21", "sr.s.2", "sr..1", null];
      yield* Effect.forEach(identifiers, (identifier, index) =>
        recordWatchRecording(
          sql,
          recording(`run-${index}`, identifier, `2026-12-21T0${index}:00:00Z`),
        ),
      );
      const runs = (yield* listRuns(sql)).items;
      expect(runs).toHaveLength(5);
      expect(Arr.filter(runs, (run) => run.scheduledRunId !== null)).toEqual([]);

      yield* recordWatchRecording(sql, recording("run-dot", "sr.s.2.1", "2026-12-21T09:00:00Z"));
      expect((yield* getRun(sql, "run-dot"))?.scheduledRunId).toBe("s.2");
    }),
  );

  it.effect("links a run after midnight to the plan of the evening before", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* recordWatchRecording(sql, recording("run-1", "sr.s-1.1", "2026-12-21T23:30:00Z"));
      const run = yield* getRun(sql, "run-1");
      expect(run).toMatchObject({ localDate: TOMORROW, scheduledRunId: "s-1" });
      expect(yield* only(sql, "s-1")).toMatchObject({ date: TODAY, status: "done" });
    }),
  );

  it.effect("a done run changes only its link", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* recordRun(sql, runInput("run-2", "2026-12-21T17:00:00Z"));
      yield* put(sql, "s-1", runRequest(TODAY, null));
      const link = runRequest(TODAY, 1, { link: { type: "run", runId: "run-1" } });
      const [done] = yield* put(sql, "s-1", link);
      expect(done).toMatchObject({ status: "done", runId: "run-1", revision: 2 });
      expect((yield* put(sql, "s-1", link))[0]).toEqual(done);

      expect(yield* refusal(put(sql, "s-1", runRequest(TOMORROW, 2)))).toBe("invalid");
      expect(yield* refusal(put(sql, "s-1", runRequest(TODAY, 2, { status: "skipped" })))).toBe(
        "invalid",
      );
      expect(
        yield* refusal(put(sql, "s-1", runRequest(TOMORROW, 2, { link: { type: "none" } }))),
      ).toBe("invalid");
      expect(
        yield* refusal(
          put(sql, "s-2", runRequest(TODAY, null, { link: { type: "run", runId: "run-1" } })),
        ),
      ).toBe("invalid");

      yield* put(sql, "s-1", runRequest(TODAY, 2, { link: { type: "run", runId: "run-2" } }));
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBeNull();
      expect((yield* getRun(sql, "run-2"))?.scheduledRunId).toBe("s-1");
      const [unlinked] = yield* put(sql, "s-1", runRequest(TODAY, 3, { link: { type: "none" } }));
      expect(unlinked).toMatchObject({ status: "planned", revision: 4 });
      expect(unlinked).not.toHaveProperty("runId");
      expect((yield* getRun(sql, "run-2"))?.scheduledRunId).toBeNull();
    }),
  );

  it.effect("a move that lost the race with the recording conflicts", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* recordWatchRecording(sql, recording("run-1", "sr.s-1.1"));
      expect(yield* refusal(put(sql, "s-1", runRequest(TOMORROW, 1)))).toBe("conflict");
    }),
  );
});

describe("a delete of something that a scheduled run uses", () => {
  it.effect("plans the scheduled run again after a delete of its recording", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      const upload = runInput("run-1", "2026-12-21T07:00:00Z", { preparedRunId: "sr.s-1.1" });
      yield* recordWatchRecording(sql, upload);
      yield* deleteRun(sql, "run-1");
      const released = yield* only(sql, "s-1");
      expect(released).toMatchObject({ status: "planned", revision: 3 });
      expect(released).not.toHaveProperty("runId");
      yield* recordWatchRecording(sql, upload);
      expect(yield* only(sql, "s-1")).toEqual(released);
      yield* recordWatchRecording(
        sql,
        runInput("run-2", "2026-12-21T09:00:00Z", { preparedRunId: "sr.s-1.3" }),
      );
      expect(yield* only(sql, "s-1")).toMatchObject({ status: "done", runId: "run-2" });
    }),
  );

  /** Completes `s-1`, edits its workout to 6 repeats, makes the change, and deletes the recording. */
  const releaseAfterEdit = <E = never>(
    request: ReturnType<typeof runRequest>,
    change: (sql: UserStoreSql) => Effect.Effect<unknown, E> = () => Effect.void,
    nowMs = NOW,
  ) =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", request);
      yield* recordWatchRecording(
        sql,
        runInput("run-1", "2026-12-21T07:00:00Z", { preparedRunId: "sr.s-1.1" }),
      );
      yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 6), 1), NOW);
      yield* change(sql);
      const done = yield* only(sql, "s-1");
      expect(done).toMatchObject({ status: "done", revision: 2 });
      yield* deleteRun(sql, "run-1").pipe(Effect.provideService(Clock.Clock, clockAt(nowMs)));
      const planned = yield* only(sql, "s-1");
      expect(planned).toMatchObject({ status: "planned", revision: 3 });
      return { done, planned };
    });

  it.effect("plans a run of today or later with the workout that changed after the recording", () =>
    Effect.gen(function* () {
      for (const date of [TODAY, TOMORROW]) {
        const { done, planned } = yield* releaseAfterEdit(runRequest(date, null));
        expect([countOf(done), done?.workoutRevision], date).toEqual([5, 1]);
        expect([countOf(planned), planned?.workoutRevision], date).toEqual([6, 2]);
      }
    }),
  );

  it.effect("plans a run of an earlier day with its own copy, by the day of the runner", () =>
    Effect.gen(function* () {
      const inZone = (timeZone: string) => (sql: UserStoreSql) => updateSettings(sql, { timeZone });
      const cases = [
        { date: YESTERDAY, count: 5 },
        // 23:30 UTC on Monday is 00:30 on Tuesday in Amsterdam and 15:30 on Monday in Los Angeles.
        { date: TODAY, zone: "Europe/Amsterdam", count: 5 },
        { date: TODAY, zone: "America/Los_Angeles", count: 6 },
      ];
      const nowMs = Date.parse("2026-12-21T23:30:00Z");
      for (const { count, date, zone = "UTC" } of cases) {
        const { planned } = yield* releaseAfterEdit(runRequest(date, null), inZone(zone), nowMs);
        expect(countOf(planned), `${date} ${zone}`).toBe(count);
      }
    }),
  );

  it.effect("plans a run with its own copy when no current workout exists for it", () =>
    Effect.gen(function* () {
      const template = { type: "template", templateId: "tempo", values: { minutes: 25 } } as const;
      const deleted = yield* releaseAfterEdit(runRequest(TODAY, null), (sql) =>
        deleteWorkout(sql, "w-1", 2, NOW),
      );
      const damages = [
        "UPDATE workouts SET document = '{}'",
        // A step of 100 hours is above the limit of a scheduled run.
        "UPDATE workouts SET document = replace(document, '240', '360000')",
        "UPDATE workouts SET revision = 0",
      ];
      const unreadable = yield* Effect.forEach(damages, (statement) =>
        releaseAfterEdit(runRequest(TODAY, null), (sql) => sql.exec(statement)),
      );
      const fromTemplate = yield* releaseAfterEdit(runRequest(TODAY, null, { source: template }));
      for (const { done, planned } of [deleted, ...unreadable, fromTemplate]) {
        expect(planned?.workout).toEqual(done?.workout);
        expect(planned?.workoutRevision).toBe(done?.workoutRevision);
      }
    }),
  );

  it.effect("keeps the recording after a delete of its scheduled run", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* put(sql, "s-1", runRequest(TODAY, null));
      yield* recordWatchRecording(
        sql,
        runInput("run-1", "2026-12-21T07:00:00Z", { preparedRunId: "sr.s-1.1" }),
      );
      yield* remove(sql, "s-1", 2);
      expect((yield* getRun(sql, "run-1"))?.scheduledRunId).toBeNull();
      expect(yield* getPlannedForRun(sql, "run-1", NOW)).toBeNull();
    }),
  );

  it.effect("takes a deleted route from the run and raises its revision", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* createRoute(sql, "route_1", {
        name: "Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      });
      yield* put(sql, "s-1", runRequest(TODAY, null, { routeId: "route_1" }));
      yield* put(sql, "s-2", runRequest(TODAY, null));
      yield* deleteRoute(sql, "route_1");
      const freed = yield* only(sql, "s-1");
      expect(freed).toMatchObject({ revision: 2 });
      expect(freed).not.toHaveProperty("routeId");
      expect(yield* only(sql, "s-2")).toMatchObject({ revision: 1 });
    }),
  );

  it.effect("gives a repeated route delete the answer of the first one", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* createRoute(sql, "route_1", {
        name: "Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      });
      const first = yield* deleteRoute(sql, "route_1");
      expect(first).not.toBeNull();
      expect(yield* deleteRoute(sql, "route_1")).toEqual(first);
      expect(yield* deleteRoute(sql, "an-id-that-never-existed")).toBeNull();
    }),
  );
});

describe("the prepared runs of the watch", () => {
  it.effect("starts at the day of the runner and ends 6 days later", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      yield* updateSettings(sql, {
        timeZone: "Europe/Amsterdam",
        cpMode: "manual",
        manualCpWatts: 300,
      });
      const days = [TODAY, TOMORROW, "2026-12-28", "2026-12-29"];
      yield* Effect.forEach(days, (date) => put(sql, date, runRequest(date, null)));
      yield* put(sql, "skipped", runRequest(TOMORROW, null, { status: "skipped" }));
      const atHalfPastMidnight = Date.parse("2026-12-21T23:30:00Z");
      const source = yield* getPreparedSource(sql, atHalfPastMidnight);
      expect(source.context.today).toBe(TOMORROW);
      const set = yield* preparedRunSet(source, atHalfPastMidnight);
      expect(set.today).toBe(TOMORROW);
      expect(Arr.map(set.runs, (run) => run.date)).toEqual([TOMORROW, "2026-12-28"]);
      const work = { type: "power", minWatts: 300, maxWatts: 300 };
      expect(set.runs[0]?.steps[0]?.target).toEqual(work);
      const first = yield* preparedRunsV1(source);
      expect(first.runs[0]).toMatchObject({ id: `sr.${TOMORROW}.1`, date: TOMORROW });
      expect(first.runs[0]?.steps[0]?.target).toEqual(work);
    }),
  );

  it.effect("sends each run without its power targets when the runner has no critical power", () =>
    Effect.gen(function* () {
      const sql = yield* openPlanStore;
      const easy = repeatWorkout("w-easy", 1);
      const [element] = easy.elements;
      const steps = element?.type === "repeat" ? Arr.drop(element.steps, 1) : [];
      yield* putWorkout(sql, "w-easy", workoutRequest({ ...easy, elements: steps }, null), NOW);
      yield* put(sql, "needs-cp", runRequest(TODAY, null));
      yield* put(
        sql,
        "no-target",
        runRequest(TODAY, null, { source: { type: "saved", workoutId: "w-easy" } }),
      );
      const source = yield* getPreparedSource(sql, NOW);
      const set = yield* preparedRunSet(source, NOW);
      expect(set).not.toHaveProperty("cpWatts");
      const [withoutCp] = Arr.filter(set.runs, (run) => run.scheduledRunId === "needs-cp");
      const [withoutTarget] = Arr.filter(set.runs, (run) => run.scheduledRunId === "no-target");
      expect(withoutCp?.powerTargetsOff).toBe(true);
      expect(Arr.map(withoutCp?.steps ?? [], ({ end, target }) => ({ end, target }))).toEqual(
        Arr.flatMap(Arr.range(1, 5), () => [
          { end: { type: "time", seconds: 240 }, target: { type: "none" } },
          { end: { type: "time", seconds: 120 }, target: { type: "none" } },
        ]),
      );
      expect(withoutTarget?.name).toBeDefined();
      expect(withoutTarget).not.toHaveProperty("powerTargetsOff");
      // Version 1 cannot tell that the targets are off, so it keeps leaving the run out.
      const first = yield* preparedRunsV1(source);
      expect(Arr.map(first.runs, (run) => run.id)).toEqual(["sr.no-target.1"]);
    }),
  );
});
