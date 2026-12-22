/**
 * The load of the weeks of a training plan and its limit
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * A number without a source in this file is a choice of Leveret.
 */
import { collect } from "./Collect.ts";
import { decayFactor, FITNESS_DAYS, nextAverage } from "./Fitness.ts";

/** The days of a week. */
export const DAYS_PER_WEEK = 7;

/** The largest rise of fitness in one week, in points. */
export const MAX_WEEKLY_RISE = 5;

/** The largest rise of fitness over the last 4 weeks, in points. */
export const MAX_FOUR_WEEK_RISE = 18;

/**
 * The days after the first stored run in which fitness still rises from its
 * start at 0. With a constant daily load `L`, fitness rises 0.35 L in the 28
 * days before day 42, and 0.18 L in the 28 days before day 70. A choice.
 */
export const SHORT_HISTORY_DAYS = 70;

/** The weekly load of a runner without a base: about 3 easy runs of 30 minutes. A choice. */
export const MIN_START_LOAD = 80;

/** The load of a normal week over the normal week before it. A choice. */
const NORMAL_WEEK_GROWTH = 1.06;

/** The same on the way back to the load before a break. A choice. */
const RETURN_WEEK_GROWTH = 1.1;

/** The part of the load that holds the fitness, at the start of the way back. A choice. */
const RETURN_START_SHARE = 0.8;

/** The weeks before the race in which the load rises. Earlier weeks hold their load, or rise back to the load before a break. A choice. */
export const BUILD_UP_WEEKS = 24;

/** The part of the normal load in a deload week. A choice. */
const DELOAD_SHARE = 0.8;

/** The parts of the highest load in the taper weeks and in the race week, without the race. Choices. */
const TAPER_SHARES = [0.75, 0.55] as const;
const RACE_WEEK_SHARE = 0.4;

/** The highest weekly load that a plan builds to, by race distance. Choices. */
const PEAK_LOADS: ReadonlyArray<{ readonly upToM: number; readonly load: number }> = [
  { upToM: 5000, load: 350 },
  { upToM: 10_000, load: 400 },
  { upToM: 21_100, load: 500 },
  { upToM: Number.POSITIVE_INFINITY, load: 600 },
];

/** How far a runner above the highest load of the distance still rises. A choice. */
const HIGH_START_GROWTH = 1.1;

/** What a week does in the plan. */
export type WeekRole =
  | { readonly kind: "normal"; readonly weeksToRace: number }
  | { readonly kind: "deload" }
  | { readonly kind: "taper"; readonly index: 0 | 1 }
  | { readonly kind: "race" };

/** The loads that the next week starts from. */
export interface LoadPath {
  /** The load of the last normal week. */
  readonly normalLoad: number;
  /** The load of the highest week. */
  readonly highestLoad: number;
  readonly ceiling: number;
  /** The normal load before a break. Below it, a normal week rises at any time. 0 without a break. */
  readonly earlierLoad: number;
}

/** The start of a load path: the mean weekly load, or the load that keeps the fitness. */
export const startLoadPath = (
  meanWeeklyLoad: number | null,
  fitness: number,
  raceDistanceM: number,
): LoadPath => {
  const start = Math.max(MIN_START_LOAD, meanWeeklyLoad ?? fitness * DAYS_PER_WEEK);
  const [peak = 0] = collect(PEAK_LOADS, (entry) =>
    raceDistanceM <= entry.upToM ? entry.load : undefined,
  );
  return {
    normalLoad: start,
    highestLoad: start,
    ceiling: Math.max(peak, start * HIGH_START_GROWTH),
    earlierLoad: 0,
  };
};

/** A path back to the load before a break. Its ceiling is the one of a start at that load. */
export const returnTo = (path: LoadPath, earlierLoad: number): LoadPath => ({
  ...path,
  ceiling: Math.max(path.ceiling, earlierLoad * HIGH_START_GROWTH),
  earlierLoad,
});

/**
 * The load of the first normal week after a break. The mean load of the last
 * weeks counts the empty weeks, so the fitness that is left can give a higher
 * start. The start is never above the load before the break.
 */
export const returnStartLoad = (startLoad: number, fitness: number, earlierLoad: number): number =>
  Math.max(startLoad, Math.min(earlierLoad, RETURN_START_SHARE * fitness * DAYS_PER_WEEK));

/** The load of the next normal week. */
const normalWeekLoad = (
  { ceiling, earlierLoad, normalLoad }: LoadPath,
  weeksToRace: number,
  isShortHistory: boolean,
): number => {
  const growth = weeksToRace > BUILD_UP_WEEKS ? 1 : NORMAL_WEEK_GROWTH;
  const backGrowth = isShortHistory ? NORMAL_WEEK_GROWTH : RETURN_WEEK_GROWTH;
  const back = Math.min(earlierLoad, normalLoad * backGrowth);
  return Math.min(ceiling, Math.max(normalLoad * growth, back));
};

/**
 * The load that a week asks for before its limit. A week with a short history
 * has no limit on the rise of fitness, so its way back is slower.
 */
export const askedLoad = (path: LoadPath, role: WeekRole, isShortHistory = false): number => {
  switch (role.kind) {
    case "normal":
      return normalWeekLoad(path, role.weeksToRace, isShortHistory);
    case "deload":
      return path.normalLoad * DELOAD_SHARE;
    case "taper":
      return path.highestLoad * TAPER_SHARES[role.index];
    case "race":
      return path.highestLoad * RACE_WEEK_SHARE;
  }
};

/** The fitness after one more day for each load. */
export const fitnessAfter = (fitness: number, dailyLoads: ReadonlyArray<number>): number => {
  let value = fitness;
  for (const load of dailyLoads) {
    value = nextAverage(value, load, FITNESS_DAYS);
  }
  return value;
};

/** Tells if a rise of fitness in the week of `monday` can come from its start at 0. */
export const hasShortHistory = (firstRunDay: number | null, monday: number): boolean =>
  firstRunDay !== null && monday - firstRunDay < SHORT_HISTORY_DAYS;

/**
 * An average of `days` days without its start at 0. For a constant load it is
 * the value that the average reaches after a long time.
 */
export const settledAverage = (average: number, days: number, averageDays: number): number =>
  days <= 0 ? average : average / (1 - decayFactor(averageDays) ** days);

/** The fitness around the week that gets a limit. */
export interface FitnessStart {
  /** The fitness at the end of the week before. */
  readonly weekStart: number;
  /** The fitness 28 days before the end of the week. */
  readonly fourWeeksBefore: number;
}

/**
 * The largest load that a plan can add to a week. `fixedLoads` holds the load
 * of each day that the plan does not change, Monday first. The added load
 * counts as if all of it falls on the last day, where it adds the most
 * fitness, so the limits hold for each spread over the days.
 */
export const addableLoad = (
  { fourWeeksBefore, weekStart }: FitnessStart,
  fixedLoads: ReadonlyArray<number>,
): number => {
  const highest = Math.min(weekStart + MAX_WEEKLY_RISE, fourWeeksBefore + MAX_FOUR_WEEK_RISE);
  const room = highest - fitnessAfter(weekStart, fixedLoads);
  return Math.max(0, room / (1 - decayFactor(FITNESS_DAYS)));
};
