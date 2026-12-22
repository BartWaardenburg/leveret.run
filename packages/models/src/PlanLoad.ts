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

/** The weeks before the race in which the load rises. Earlier weeks hold their load. A choice. */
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
}

/** The load that the last weeks carry: their mean, or the load that keeps the fitness. */
export const startLoad = (meanWeeklyLoad: number | null, fitness: number): number =>
  Math.max(MIN_START_LOAD, meanWeeklyLoad ?? fitness * DAYS_PER_WEEK);

/** The start of a load path at a weekly load. */
export const startLoadPath = (start: number, raceDistanceM: number): LoadPath => {
  const [peak = 0] = collect(PEAK_LOADS, (entry) =>
    raceDistanceM <= entry.upToM ? entry.load : undefined,
  );
  return {
    normalLoad: start,
    highestLoad: start,
    ceiling: Math.max(peak, start * HIGH_START_GROWTH),
  };
};

/** The rounding error that a product or a sum of loads can have. */
const ROUNDING_ERROR = 1e-6;

/** A load in whole points. A load that is a rounding error below a whole number is that number. */
export const wholeLoad = (load: number): number => Math.floor(load + ROUNDING_ERROR);

/** The load that a week asks for before its limit. */
export const askedLoad = (path: LoadPath, role: WeekRole): number => {
  switch (role.kind) {
    case "normal": {
      const growth = role.weeksToRace > BUILD_UP_WEEKS ? 1 : NORMAL_WEEK_GROWTH;
      return Math.min(path.ceiling, path.normalLoad * growth);
    }
    case "deload":
      return path.normalLoad * DELOAD_SHARE;
    case "taper":
      return path.highestLoad * TAPER_SHARES[role.index];
    case "race":
      return path.highestLoad * RACE_WEEK_SHARE;
  }
};

/** The rise of a normal week for a runner below the full plan. A choice. */
const RETURN_GROWTH = 1.1;

/** The part of the load that holds the fitness, from which a runner can go on after a break. A choice. */
const RETURN_FITNESS_SHARE = 0.8;

/** The largest part of the plan that one week with too little training takes. A choice. */
const LARGEST_WEEKLY_LOSS = 0.2;

/** The part of the planned load that counts as all of it. A choice. */
const FULL_FROM_SHARE = 0.97;

/** The smallest part of a planned week that an adaptation can ask for and still count as training. A choice. */
const SMALLEST_ADAPTED_SHARE = 0.5;

/** One week of the full plan: the plan as if the runner followed it from its first day. */
export interface FullWeek {
  /** The load that the week asks for. */
  readonly load: number;
  /** The load of its runs, which cannot always fill the week. */
  readonly planned: number;
}

/** What the real training carries. Each part is higher, or the same, after more training. */
export interface Support {
  /** The part of the full plan, from 0 to 1. */
  readonly share: number;
  /** The load of the last normal week, and what the full plan asked for in it. */
  readonly asked: number;
  readonly full: number;
  /** The part of the last week that the runner did, from 0 to 1. */
  readonly lastShare: number;
}

/**
 * The support at the start of a plan. `level` is the load that the full plan
 * starts from. A runner who trains less now starts at the load of the last
 * weeks, or at 80 % of the load that holds the fitness when that is higher.
 */
export const startSupport = (start: number, fitness: number, level: number): Support => ({
  share: 1,
  asked: Math.max(start, Math.min(level, RETURN_FITNESS_SHARE * fitness * DAYS_PER_WEEK)),
  full: level,
  lastShare: 1,
});

/** What decides how fast a week can go back to the full plan. */
export interface SupportedWeek {
  readonly isNormal: boolean;
  /** The first normal week of a plan rises as a week of a new plan does. */
  readonly isFirst: boolean;
  /** A short history has no limit on the rise of fitness, so its rise is lower. */
  readonly isShortHistory: boolean;
}

/**
 * The load of a week before its adaptations: the part of the full plan that
 * the training supports. It rises as the full plan does, or by 10 % in a
 * normal week when that is more.
 */
export const supportedLoad = (
  { asked, full, share }: Support,
  { load }: FullWeek,
  { isFirst, isNormal, isShortHistory }: SupportedWeek,
): number => {
  const growth = isFirst || isShortHistory ? NORMAL_WEEK_GROWTH : RETURN_GROWTH;
  const highest = Math.max((asked * load) / full, isNormal ? asked * growth : 0);
  return Math.max(Math.min(load, MIN_START_LOAD), Math.min(load * share, highest));
};

/**
 * The part of a planned week that the runner did, as the part of the full plan
 * that it supports. The square root makes the plan hold for a runner who always
 * does the same part of it: 70 % of 70 % supports 70 %.
 */
const supportedShare = (planned: number, done: number): number =>
  planned <= 0 ? 1 : Math.min(1, Math.sqrt(done / (planned * FULL_FROM_SHARE)));

/**
 * The support after a week. It compares the real load with the full plan and
 * never with the lowered one, so more training never gives less. The first
 * week of an illness or a vacation takes nothing from a runner who trained.
 */
export const supportAfter = (
  support: Support,
  { load, planned }: FullWeek,
  week: {
    readonly isNormal: boolean;
    readonly factor: number;
    readonly supported: number;
    readonly done: number;
  },
): Support => {
  const lastShare = supportedShare(
    planned * Math.max(SMALLEST_ADAPTED_SHARE, week.factor),
    week.done,
  );
  const loss = LARGEST_WEEKLY_LOSS * (week.factor < 1 ? 1 - support.lastShare : 1);
  return {
    share: Math.max(lastShare, support.share * (1 - loss)),
    ...(week.isNormal && load > 0
      ? { asked: week.supported, full: load }
      : { asked: support.asked, full: support.full }),
    lastShare,
  };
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
