/**
 * When a runner can do a hard run, and how much load it can have. The plan
 * and the workout for today use the same rules. Each number is a choice of
 * Leveret (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */

import { FATIGUE_DAYS, FITNESS_DAYS } from "@leveret/models/Fitness";
import { DAYS_PER_WEEK, hasShortHistory, settledAverage } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { mondayOf } from "./Calendar.ts";

/** The fitness below which a runner gets easy and long runs only. */
const MIN_FITNESS_FOR_HARD = 20;

/** The runs in 28 days below which a runner first gets weeks without a hard run. */
const MIN_RECENT_RUNS = 6;

/** The number of those weeks. */
const EASY_WEEKS_AFTER_BREAK = 3;

/** The days of history that a runner needs before the first hard run. */
const MIN_HISTORY_DAYS = 4 * DAYS_PER_WEEK;

/** The load of one hard run as a multiple of fitness, and its lowest limit. */
const HARD_LOAD_PER_FITNESS = 1.5;
const MIN_HARD_LOAD_LIMIT = 40;

/** What the training before a day tells about a runner. */
export interface Readiness {
  /** The fitness. With a short history, without its start at 0. */
  readonly fitness: number;
  /** The form, in the same way. */
  readonly form: number;
  /** The days since the first run of a short history, else infinite. */
  readonly historyDays: number;
}

/** The readiness on a day from the fitness and the form at the end of the day before. */
export const readinessOn = (
  day: number,
  firstRunDay: number | null,
  { fitness, form }: { readonly fitness: number; readonly form: number },
): Readiness => {
  if (firstRunDay === null || !hasShortHistory(firstRunDay, mondayOf(day))) {
    return { fitness, form, historyDays: Number.POSITIVE_INFINITY };
  }
  const historyDays = day - firstRunDay;
  const settled = settledAverage(fitness, historyDays, FITNESS_DAYS);
  const fatigue = settledAverage(fitness - form, historyDays, FATIGUE_DAYS);
  return { fitness: settled, form: settled - fatigue, historyDays };
};

/** What decides if a runner can do a hard run. */
export interface HardRunBase extends Pick<Readiness, "fitness" | "historyDays"> {
  /** The number of runs in the last 28 days. */
  readonly recentRuns: number;
  /** The planned weeks between the start of the plan and the week of the run. */
  readonly weeksOfPlan: number;
}

/** Tells if a runner has the base for a hard run. */
export const hasBaseForHardRuns = ({
  fitness,
  historyDays,
  recentRuns,
  weeksOfPlan,
}: HardRunBase): boolean =>
  fitness >= MIN_FITNESS_FOR_HARD &&
  historyDays >= MIN_HISTORY_DAYS &&
  (recentRuns >= MIN_RECENT_RUNS || weeksOfPlan >= EASY_WEEKS_AFTER_BREAK);

/** The largest load of one hard run at a fitness. */
export const hardLoadLimit = (fitness: number): number =>
  Math.max(MIN_HARD_LOAD_LIMIT, fitness * HARD_LOAD_PER_FITNESS);

/** The days with at most one run from which a runner had a break. */
const BREAK_DAYS = 2 * DAYS_PER_WEEK;

/** The most weeks without a hard run after a break. */
const MAX_EASY_WEEKS = 3;

/**
 * Tells if a day is past the easy weeks after each break. A break is 14 days
 * or more with at most one run, whatever its cause. It gives as many easy weeks
 * as it had, 3 at most, from the run that ends it. A second break adds its own
 * easy weeks and never ends the ones of the first.
 */
export const isPastBreaks = (runDays: ReadonlyArray<number>, day: number): boolean => {
  const days = Arr.sort(
    Arr.dedupe([...Arr.filter(runDays, (each) => each < day), day]),
    Order.Number,
  );
  return Arr.every(days, (end, index) =>
    Arr.every([1, 2], (back) => {
      const idle = end - (days[index - back] ?? end) - 1;
      const easyWeeks = Math.min(MAX_EASY_WEEKS, Math.floor(idle / DAYS_PER_WEEK));
      return idle < BREAK_DAYS || day >= end + easyWeeks * DAYS_PER_WEEK;
    }),
  );
};
