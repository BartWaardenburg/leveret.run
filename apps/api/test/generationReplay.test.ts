import { describe, expect, it } from "@effect/vitest";
import type { StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { addDays } from "../src/time/localDate.ts";
import { updateSettings } from "../src/userStore/entities.ts";
import { preparedRunIdOf } from "../src/userStore/runLink.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { recordWatchRecording } from "../src/userStore/store.ts";
import {
  allRuns,
  dryRun,
  easyRun,
  generate,
  HALF_MARATHON,
  openTrainedStore,
  runsOfDay,
  sizeOf,
  TODAY,
} from "./support/generation.ts";

const CP_WATTS = 270;
const SPEED_MPS = 3;

/** Records a run at a part of its planned time, at the power that gives the planned load. */
const doRun = (sql: UserStoreSql, run: StoredScheduledRun, share: number) => {
  const { load = 0, seconds = 0 } = plannedTotals(run.workout, CP_WATTS, SPEED_MPS);
  const watts = CP_WATTS * Math.sqrt((load * 36) / seconds);
  const durationSec = Math.round(seconds * share);
  return recordWatchRecording(
    sql,
    easyRun(run.date, 60, {
      durationSec,
      distanceM: durationSec * SPEED_MPS,
      averagePowerW: watts,
      powerW: Arr.makeBy(durationSec, () => watts),
      preparedRunId: preparedRunIdOf(run.id, run.revision),
    }),
  );
};

const morningOf = (date: string): number => Date.parse(`${date}T06:00:00.000Z`);

const openRunnerStore = Effect.gen(function* () {
  const sql = yield* openTrainedStore;
  yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: CP_WATTS }, null);
  return sql;
});

const DAYS = Arr.takeWhile(
  Arr.makeBy(200, (index) => addDays(TODAY, index)),
  (date) => date < HALF_MARATHON.date,
);

describe("a runner who follows the plan in the store", () => {
  it.effect("gets no change from a generation on any day", () =>
    Effect.gen(function* () {
      const sql = yield* openRunnerStore;
      const first = yield* generate(sql, morningOf(TODAY));
      for (const date of DAYS) {
        const next = yield* dryRun(sql, morningOf(date));
        expect([date, ...sizeOf(next)]).toEqual([date, 0, 0, 0]);
        expect(next.plan.blockWeeks, date).toEqual(first.plan.blockWeeks);
        for (const run of runsOfDay(yield* allRuns(sql), date)) {
          yield* doRun(sql, run, 1);
        }
      }
    }).pipe(Effect.scoped),
  );

  it.effect("gets the same plan when each Monday writes a new one", () =>
    Effect.gen(function* () {
      const sql = yield* openRunnerStore;
      const first = yield* generate(sql, morningOf(TODAY));
      for (const [index, date] of DAYS.entries()) {
        if (index % 7 === 5) {
          const { plan } = yield* generate(sql, morningOf(date));
          expect(plan.blockWeeks, date).toEqual(first.plan.blockWeeks);
        }
        for (const run of runsOfDay(yield* allRuns(sql), date)) {
          yield* doRun(sql, run, 1);
        }
      }
    }).pipe(Effect.scoped),
  );

  it.effect("gets a lower plan that holds when they do 70 %", () =>
    Effect.gen(function* () {
      const sql = yield* openRunnerStore;
      const first = yield* generate(sql, morningOf(TODAY));
      const budgets: Array<number> = [];
      for (const [index, date] of DAYS.entries()) {
        if (index % 7 === 5) {
          budgets.push((yield* generate(sql, morningOf(date))).weeks[0]?.loadAfter ?? 0);
        }
        for (const run of runsOfDay(yield* allRuns(sql), date)) {
          yield* doRun(sql, run, 0.7);
        }
      }
      const planned = Arr.map(first.plan.blockWeeks.slice(1), (week) => week.loadBudget);
      const taperFrom = planned.length - 3;
      for (const [index, budget] of budgets.slice(1, taperFrom).entries()) {
        const share = budget / (planned[index + 1] ?? 1);
        expect(share, `week ${index + 3}`).toBeLessThan(0.85);
        expect(share, `week ${index + 3}`).toBeGreaterThan(0.4);
      }
    }).pipe(Effect.scoped),
  );
});
