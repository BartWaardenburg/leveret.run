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
  setPlan,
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

/** Does each planned run of a day at a part of its planned time. */
const doDay = Effect.fnUntraced(function* (sql: UserStoreSql, date: string, share: number) {
  for (const run of runsOfDay(yield* allRuns(sql), date)) {
    yield* doRun(sql, run, share);
  }
});

const morningOf = (date: string): number => Date.parse(`${date}T06:00:00.000Z`);

const openRunnerStore = Effect.gen(function* () {
  const sql = yield* openTrainedStore;
  yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: CP_WATTS }, null);
  return sql;
});

/** The Monday after 3 weeks without a run, in days after `TODAY`. */
const RESTART_DAY = 47;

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
        yield* doDay(sql, date, 1);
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
        yield* doDay(sql, date, 1);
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
          const { plan, weeks } = yield* generate(sql, morningOf(date));
          const monday = weeks[0]?.weekStart;
          const [week] = Arr.filter(plan.blockWeeks, ({ startDate }) => startDate === monday);
          budgets.push(week?.loadBudget ?? 0);
        }
        yield* doDay(sql, date, 0.7);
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

  it.effect("goes back to the load before a break, and gets the same plan on the way", () =>
    Effect.gen(function* () {
      const sql = yield* openRunnerStore;
      const race = { ...HALF_MARATHON, date: addDays(TODAY, 45 * 7 + 1) };
      yield* setPlan(sql, race);
      const first = yield* generate(sql, morningOf(TODAY));
      const before = first.plan.blockWeeks[1]?.loadBudget ?? 0;
      let back = first.plan.blockWeeks;
      for (const index of Arr.range(0, 80)) {
        const date = addDays(TODAY, index);
        if (index % 7 === 5) {
          const { plan } = yield* generate(sql, morningOf(date));
          if (index > RESTART_DAY) {
            expect(plan.blockWeeks, date).toEqual(back);
          }
          back = plan.blockWeeks;
        }
        if (index < RESTART_DAY - 21 || index >= RESTART_DAY) {
          yield* doDay(sql, date, 1);
        }
      }
      const highest = (weeks: typeof back): number =>
        Math.max(...Arr.map(weeks, (week) => week.loadBudget));
      const held = back.slice(7, -24);
      expect(held[0]?.loadBudget).toBeLessThan(before * 0.5);
      expect(highest(held)).toBeGreaterThan(before * 0.6);
      // Another race starts a new plan, which goes on with the way back.
      yield* setPlan(sql, { ...race, date: addDays(race.date, 7) });
      const other = yield* dryRun(sql, morningOf(addDays(TODAY, 81)));
      expect(highest(other.plan.blockWeeks.slice(0, -24))).toBeGreaterThan(before * 0.6);
    }).pipe(Effect.scoped),
  );
});
