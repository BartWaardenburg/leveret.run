/** A runner with 9 weeks of history and a goal race, for the generation tests. */
import type { GeneratePlanResponse } from "@leveret/contract/Generation";
import type { GoalRace, PlanAdaptation } from "@leveret/contract/Plan";
import type { StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { addDays } from "../../src/time/localDate.ts";
import { generatePlan } from "../../src/userStore/generation.ts";
import { putPlan } from "../../src/userStore/plan.ts";
import { listScheduledRuns } from "../../src/userStore/scheduledRuns.ts";
import type { RecordRunInput, UserStoreSql } from "../../src/userStore/schema.ts";
import { recordRun } from "../../src/userStore/store.ts";
import { clockAt } from "./plan.ts";
import { runInput } from "./runs.ts";
import { openMemoryStore } from "./userStore.ts";

/** Wednesday 2026-12-23, noon in UTC. */
export const NOW = Date.parse("2026-12-23T12:00:00.000Z");
export const TODAY = "2026-12-23";
export const MONDAY = "2026-12-21";

export const HALF_MARATHON: GoalRace = {
  name: "Spring half",
  date: "2027-04-11",
  distanceKm: 21.0975,
  targetMinSec: 5400,
  targetMaxSec: 5700,
};

/** An easy run at 70 % of critical power, 3 m/s. */
export const easyRun = (
  date: string,
  minutes: number,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput =>
  runInput(`run-${date}`, `${date}T08:00:00.000Z`, {
    durationSec: minutes * 60,
    distanceM: minutes * 180,
    averagePowerW: 189,
    averageSpeedMps: 3,
    powerW: Arr.makeBy(minutes * 60, () => 189),
    bestEfforts: [],
    ...overrides,
  });

/** Records an easy run on Tuesday, Thursday and Saturday and a long one on Sunday, 9 weeks. */
export const recordHistory = Effect.fnUntraced(function* (sql: UserStoreSql) {
  for (const week of Arr.range(1, 9)) {
    const monday = addDays(MONDAY, -7 * (10 - week));
    for (const [weekday, minutes] of [
      [1, 60],
      [3, 60],
      [5, 60],
      [6, 80],
    ] as const) {
      yield* recordRun(sql, easyRun(addDays(monday, weekday), minutes));
    }
  }
});

export const setPlan = (
  sql: UserStoreSql,
  goalRace: GoalRace | null,
  adaptations: ReadonlyArray<PlanAdaptation> = [],
): ReturnType<typeof putPlan<never>> =>
  putPlan(sql, { goalRace, blockWeeks: [], adaptations }, NOW);

export const openTrainedStore: Effect.Effect<UserStoreSql, never, Scope.Scope> = Effect.gen(
  function* () {
    const sql = yield* openMemoryStore;
    yield* Effect.orDie(recordHistory(sql));
    yield* Effect.orDie(setPlan(sql, HALF_MARATHON));
    return sql;
  },
).pipe(Effect.provideService(Clock.Clock, clockAt(NOW)));

type Generated = ReturnType<typeof generatePlan<never>>;

export const dryRun = (sql: UserStoreSql, nowMs = NOW): Generated => generatePlan(sql, null, nowMs);

/** A dry run and its apply. */
export const generate = (sql: UserStoreSql, nowMs = NOW): Generated =>
  Effect.flatMap(dryRun(sql, nowMs), ({ applyToken }) => generatePlan(sql, applyToken, nowMs));

export const allRuns = (
  sql: UserStoreSql,
): Effect.Effect<
  ReadonlyArray<StoredScheduledRun>,
  Effect.Error<ReturnType<typeof listScheduledRuns<never>>>
> => Effect.map(listScheduledRuns(sql, null), ({ items }) => items);

export const runsOfDay = (
  runs: ReadonlyArray<StoredScheduledRun>,
  date: string,
): ReadonlyArray<StoredScheduledRun> => Arr.filter(runs, (run) => run.date === date);

/** The size of the difference: added, changed and removed runs. */
export const sizeOf = ({
  added,
  changed,
  removed,
}: GeneratePlanResponse): ReadonlyArray<number> => [added.length, changed.length, removed.length];
