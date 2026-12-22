/**
 * The weeks of a training plan: phases, deload weeks and run days
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 * A day is an epoch day, and a weekday is 0 for Monday to 6 for Sunday.
 */
import type { PlanPhase } from "@leveret/contract/Plan";
import { BUILD_UP_WEEKS, DAYS_PER_WEEK, type WeekRole } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

/** The shortest race distance with 2 taper weeks, in meters. */
const LONG_TAPER_FROM_M = 15_000;

/** The build phase as a share of the weeks before the peak. */
const BUILD_SHARE = 0.45;

/** Three loading weeks and one deload week, counted back from the last week before the taper. */
const DELOAD_EVERY = 4;

/** The first weeks of a plan, which are never a deload week. */
const WEEKS_BEFORE_DELOAD = 2;

const SUNDAY = 6;

/** The fewest and the most run days that a plan gives a week. */
const MIN_RUN_DAYS = 3;
const MAX_RUN_DAYS = 6;

/** The weeks that give the run days. */
export const RUN_DAY_WEEKS = 8;

/** The days that a runner without a history gets, the first ones first. A choice of Leveret. */
const DEFAULT_WEEKDAYS: ReadonlyArray<number> = [6, 1, 3, 5, 2, 0, 4];

/** The weekday of a day. 1970-01-01 was a Thursday. */
export const weekdayOf = (day: number): number =>
  (((day + 3) % DAYS_PER_WEEK) + DAYS_PER_WEEK) % DAYS_PER_WEEK;

/** The Monday of the week of a day. */
export const mondayOf = (day: number): number => day - weekdayOf(day);

/** One week of the plan before its load. */
export interface CalendarWeek {
  readonly start: number;
  readonly phase: PlanPhase;
  readonly role: WeekRole;
}

const repeat = (phase: PlanPhase, count: number): ReadonlyArray<PlanPhase> =>
  count > 0 ? Arr.replicate(phase, count) : [];

/** The phase of each week for a number of weeks to the race, with the race week. */
export const planPhases = (weeks: number, raceDistanceM: number): ReadonlyArray<PlanPhase> => {
  if (weeks < 4) {
    return [...repeat("taper", weeks - 1), "race"];
  }
  const held = Math.max(0, weeks - BUILD_UP_WEEKS);
  const taper = raceDistanceM >= LONG_TAPER_FROM_M ? 2 : 1;
  const beforeTaper = weeks - held - 1 - taper;
  const peak = beforeTaper >= 8 ? 2 : 1;
  const beforePeak = beforeTaper - peak;
  const build = beforePeak > 0 ? Math.max(1, Math.floor(beforePeak * BUILD_SHARE)) : 0;
  return [
    ...repeat("base", held + beforePeak - build),
    ...repeat("build", build),
    ...repeat("peak", peak),
    ...repeat("taper", taper),
    "race",
  ];
};

/** Tells if a week before the taper is a deload week. `loadingEnd` is the index of the first taper week. */
const isDeloadWeek = (index: number, loadingEnd: number): boolean =>
  index >= WEEKS_BEFORE_DELOAD && (loadingEnd - index) % DELOAD_EVERY === 0;

const roleOf = (phases: ReadonlyArray<PlanPhase>, phase: PlanPhase, index: number): WeekRole => {
  switch (phase) {
    case "race":
      return { kind: "race" };
    case "taper":
      return { kind: "taper", index: phases[index - 1] === "taper" ? 1 : 0 };
    case "base":
    case "build":
    case "peak":
      return isDeloadWeek(index, phases.indexOf("taper"))
        ? { kind: "deload" }
        : { kind: "normal", weeksToRace: phases.length - index };
  }
};

/** The weeks from the first Monday of the plan to the week of the race. */
export const planCalendar = (
  firstMonday: number,
  raceDay: number,
  raceDistanceM: number,
): ReadonlyArray<CalendarWeek> => {
  const count = (mondayOf(raceDay) - firstMonday) / DAYS_PER_WEEK + 1;
  const phases = planPhases(count, raceDistanceM);
  return Arr.map(phases, (phase, index) => ({
    start: firstMonday + index * DAYS_PER_WEEK,
    phase,
    role: roleOf(phases, phase, index),
  }));
};

/** The weekdays of the plan. */
export interface RunDays {
  readonly weekdays: ReadonlyArray<number>;
  readonly longDay: number;
}

const median = (values: ReadonlyArray<number>): number => {
  const sorted = Arr.sort(values, Order.Number);
  const middle = (sorted.length - 1) / 2;
  return ((sorted[Math.floor(middle)] ?? 0) + (sorted[Math.ceil(middle)] ?? 0)) / 2;
};

const countOf = (days: ReadonlyArray<number>, matches: (day: number) => boolean): number =>
  Arr.filter(days, matches).length;

/** The weekdays by the number of days on them, the most frequent first. */
const frequentWeekdays = (days: ReadonlyArray<number>): ReadonlyArray<number> =>
  Arr.sort(
    DEFAULT_WEEKDAYS,
    Order.flip(
      Order.mapInput(Order.Number, (weekday: number) =>
        countOf(days, (day) => weekdayOf(day) === weekday),
      ),
    ),
  );

/**
 * The run days of a runner from the days with a run and the days with a long
 * run of the 8 weeks before `thisMonday`: the usual number of days per week,
 * and the weekdays with the most runs. A shorter history has `weeks` full
 * weeks, and only those give the number of days.
 */
export const usualRunDays = (
  runDays: ReadonlyArray<number>,
  longRunDays: ReadonlyArray<number>,
  thisMonday: number,
  weeks: number = RUN_DAY_WEEKS,
): RunDays => {
  const inWindow = (day: number): boolean =>
    day < thisMonday && day >= thisMonday - RUN_DAY_WEEKS * DAYS_PER_WEEK;
  const days = Arr.filter(Arr.dedupe(runDays), inWindow);
  const longDays = Arr.filter(Arr.dedupe(longRunDays), inWindow);
  const perWeek = Arr.makeBy(weeks, (index) =>
    countOf(days, (day) => mondayOf(day) === thisMonday - (index + 1) * DAYS_PER_WEEK),
  );
  const count = Math.min(MAX_RUN_DAYS, Math.max(MIN_RUN_DAYS, Math.round(median(perWeek))));
  const longDay = longDays.length === 0 ? SUNDAY : (frequentWeekdays(longDays)[0] ?? SUNDAY);
  const others = Arr.filter(frequentWeekdays(days), (weekday) => weekday !== longDay);
  return { weekdays: Arr.sort([longDay, ...Arr.take(others, count - 1)], Order.Number), longDay };
};
