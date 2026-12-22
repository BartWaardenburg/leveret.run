/**
 * When a runner can do a hard run, and how much load it can have. The plan
 * and the workout for today use the same rules. Each number is a choice of
 * Leveret (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */

import { FATIGUE_DAYS, FITNESS_DAYS } from "@leveret/models/Fitness";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import type { Adaptation } from "@leveret/models/PlanAdaptation";
import { DAYS_PER_WEEK, hasShortHistory, settledAverage } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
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

/** The days of an illness from which a runner gets easy days after it, and the number of them. */
const LONG_ILLNESS_DAYS = 7;
const EASY_DAYS_AFTER_ILLNESS = 7;

/** An illness that gives easy days after it. Both days count. */
export interface Illness {
  readonly first: number;
  readonly last: number;
}

const byFirstDay = Order.mapInput(Order.Number, ({ first }: Illness) => first);

/** The illnesses of 7 days or more. Two that touch count as one. */
export const illnessesOf = (adaptations: ReadonlyArray<Adaptation>): ReadonlyArray<Illness> => {
  const all = Arr.flatMap(adaptations, ({ endDate, kind, startDate }) => {
    const first = parseIsoDateToEpochDay(startDate);
    const last = parseIsoDateToEpochDay(endDate);
    return kind === "illness" && first !== null && last !== null ? [{ first, last }] : [];
  });
  const joined: Array<Illness> = [];
  for (const { first, last } of Arr.sort(all, byFirstDay)) {
    const before = joined.at(-1);
    if (before !== undefined && first <= before.last + 1) {
      joined[joined.length - 1] = { first: before.first, last: Math.max(before.last, last) };
    } else {
      joined.push({ first, last });
    }
  }
  return Arr.filter(joined, ({ first, last }) => last - first + 1 >= LONG_ILLNESS_DAYS);
};

/** The easy days that start with a run after `idle` days with at most one run. */
const easyDaysAfter = (idle: number): number =>
  idle < BREAK_DAYS
    ? 0
    : Math.min(MAX_EASY_WEEKS, Math.floor(idle / DAYS_PER_WEEK)) * DAYS_PER_WEEK;

/**
 * Tells if a day is past the easy days after each break and each illness.
 *
 * - A break is 14 days or more with at most one run, whatever its cause. It
 *   gives as many easy weeks as it had, 3 at most, from the run that ends it. A
 *   second break adds its own easy weeks and never ends the ones of the first.
 * - Nobody knows how long the break before the first known run was. That run
 *   then gives the 28 days of a new runner.
 * - An illness of 7 days or more gives 7 easy days from the first run after it.
 */
export const isPastBreaks = (
  runDays: ReadonlyArray<number>,
  illnesses: ReadonlyArray<Illness>,
  day: number,
): boolean => {
  const days = Arr.sort(
    Arr.dedupe([...Arr.filter(runDays, (each) => each < day), day]),
    Order.Number,
  );
  const isPastRuns = Arr.every(days, (end, index) => {
    const idle = Arr.map([1, 2], (back) => end - (days[index - back] ?? end) - 1);
    const easyDays = index === 0 ? MIN_HISTORY_DAYS : easyDaysAfter(Math.max(...idle));
    return day >= end + easyDays;
  });
  return (
    isPastRuns &&
    Arr.every(illnesses, ({ last }) =>
      Arr.findFirst(days, (each) => each > last).pipe(
        Option.match({
          onNone: () => true,
          onSome: (back) => day >= back + EASY_DAYS_AFTER_ILLNESS,
        }),
      ),
    )
  );
};
