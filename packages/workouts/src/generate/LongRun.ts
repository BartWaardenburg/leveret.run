/**
 * The length of the long run in each week of a plan
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 * Each number is a choice of Leveret.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { MadeWorkout } from "./Bench.ts";
import type { CalendarWeek } from "./Calendar.ts";
import type { TemplateChoice } from "./Progress.ts";

/** The largest rise of the long run from one full week to the next. */
const MAX_STEP_KM = 2;

/** The part of the long run that each missed week takes. Its first length back is 75 % after 3 weeks. */
const LOSS_PER_MISSED_WEEK = 1 / 12;

/** The first long run of a runner without a longer one. */
const FIRST_LONG_KM = 8;

/** The longest long run by race distance. */
const CAPS: ReadonlyArray<{ readonly upToM: number; readonly km: number }> = [
  { upToM: 5000, km: 14 },
  { upToM: 10_000, km: 18 },
  { upToM: 21_100, km: 24 },
  { upToM: Number.POSITIVE_INFINITY, km: 32 },
];

/** The part of the cap at which a runner who already runs longer starts a plan. */
const HOLD_SHARE = 0.75;

const DELOAD_SHARE = 0.75;
const TAPER_SHARES = [0.6, 0.4] as const;

/** The days before the race in which a long run is at most the first taper share of the longest. */
const FULL_LENGTH_UNTIL_DAYS = 14;

/** The longest time of a long run. */
const MAX_SECONDS = 3 * 60 * 60;

/** The shortest run of the `long` template. A shorter one is an easy run on time. */
const TEMPLATE_MIN_KM = 10;

/** The limits and the step of the `easy` template, in minutes. */
const TIMED = { min: 20, max: 120, step: 5 } as const;

/** The speed that turns a distance into a time for a runner without a known speed, in m/s. */
const UNKNOWN_SPEED_MPS = 2.5;

/** What the long run of the next week starts from. */
export interface LongRunPath {
  readonly lastKm: number;
  readonly highestKm: number;
  readonly capKm: number;
  /** The long run before a break. Below it, each full week takes the largest step. 0 without a break. */
  readonly earlierKm: number;
  /** The Mondays of the weeks with a full long run. */
  readonly fullWeeks: ReadonlyArray<number>;
}

/** The longest long run of a plan for a race distance. */
export const longRunCapKm = (raceDistanceM: number): number =>
  Arr.findFirst(CAPS, (cap) => raceDistanceM <= cap.upToM).pipe(
    Option.match({ onNone: () => FIRST_LONG_KM, onSome: (cap) => cap.km }),
  );

/** A week of the plan as the long run reads it. */
type LongRunWeek = CalendarWeek & { readonly factor: number };

/** Tells if a week gets a full long run, which the next week starts from. */
const isFullWeek = (week: Pick<LongRunWeek, "factor" | "role">): boolean =>
  week.role.kind === "normal" && week.factor === 1;

/**
 * The path of a new plan from the longest run of the last 4 weeks. It starts
 * at 75 % of the cap or lower.
 */
export const startLongRuns = (
  longestKm: number,
  raceDistanceM: number,
  weeks: ReadonlyArray<LongRunWeek>,
): LongRunPath => {
  const capKm = longRunCapKm(raceDistanceM);
  const longest = Math.min(capKm, Math.max(FIRST_LONG_KM - MAX_STEP_KM, Math.floor(longestKm)));
  return {
    lastKm: Math.min(longest, Math.floor(capKm * HOLD_SHARE)),
    highestKm: Math.max(FIRST_LONG_KM, longest),
    capKm,
    earlierKm: 0,
    fullWeeks: Arr.map(Arr.filter(weeks, isFullWeek), (week) => week.start),
  };
};

/** The long runs before the way back, so the first full one has its part of the earlier length. */
export const longRunsAfterGap = (
  earlierKm: number,
  lastKm: number,
  missedWeeks: number,
): Pick<LongRunPath, "highestKm" | "lastKm"> => {
  const firstKm = Math.floor(earlierKm * (1 - missedWeeks * LOSS_PER_MISSED_WEEK));
  const before = Math.max(FIRST_LONG_KM, Math.min(firstKm, lastKm + MAX_STEP_KM)) - MAX_STEP_KM;
  return { lastKm: before, highestKm: Math.max(FIRST_LONG_KM, before) };
};

/**
 * The length of a full week. The way to the cap is spread over the full weeks
 * that are left, so the step grows after a week that was cut. The way back to
 * the length before a break takes the largest step.
 */
const fullKm = (
  { capKm, earlierKm, fullWeeks, lastKm }: LongRunPath,
  weekStart: number,
): number => {
  const weeksLeft = Math.max(1, Arr.filter(fullWeeks, (start) => start >= weekStart).length);
  const step = Math.min(MAX_STEP_KM, Math.max(0, Math.round((capKm - lastKm) / weeksLeft)));
  return Math.max(lastKm + step, Math.min(capKm, earlierKm, lastKm + MAX_STEP_KM));
};

/**
 * The planned length for a week, in whole kilometres. `recentKm` is the
 * longest run of the last 4 weeks or of the last normal week. A full long run
 * is never more than one step above it.
 */
export const longRunTargetKm = (path: LongRunPath, week: LongRunWeek, recentKm: number): number => {
  const mostKm = Math.max(FIRST_LONG_KM, recentKm + MAX_STEP_KM);
  switch (week.role.kind) {
    case "normal":
      return Math.floor(
        Math.max(FIRST_LONG_KM, Math.min(mostKm, fullKm(path, week.start))) * week.factor,
      );
    case "deload":
      return Math.floor(Math.min(mostKm, path.lastKm) * DELOAD_SHARE * week.factor);
    case "taper":
      return Math.floor(path.highestKm * TAPER_SHARES[week.role.index] * week.factor);
    case "race":
      return 0;
  }
};

/** The length for a day that is `daysToRace` days before the race. */
export const limitNearRace = (path: LongRunPath, km: number, daysToRace: number): number =>
  daysToRace < FULL_LENGTH_UNTIL_DAYS
    ? Math.min(km, Math.floor(path.highestKm * TAPER_SHARES[0]))
    : km;

/** A long run on time: the `easy` template for at most 2 hours. */
const timedChoice = (km: number, speedMps: number): TemplateChoice => {
  const minutes = (km * 1000) / speedMps / 60;
  const stepped = Math.floor(minutes / TIMED.step) * TIMED.step;
  return {
    templateId: "easy",
    values: { minutes: Math.min(TIMED.max, Math.max(TIMED.min, stepped)) },
  };
};

/**
 * The templates of a long run, the best one first. Without a speed, no
 * distance has a known load, so the run is on time.
 */
export const longRunChoices = (
  km: number,
  speedMps: number | null,
): ReadonlyArray<TemplateChoice> => {
  const speed = speedMps ?? UNKNOWN_SPEED_MPS;
  const limited = Math.min(km, Math.floor((speed * MAX_SECONDS) / 1000));
  const timed = timedChoice(limited, speed);
  return speedMps === null || limited < TEMPLATE_MIN_KM
    ? [timed]
    : [{ templateId: "long", values: { km: limited } }, timed];
};

/** The distance of a run in kilometres, with a low speed for a runner without a known one. */
export const distanceKmOf = ({
  distanceM,
  seconds = 0,
}: {
  readonly distanceM?: number;
  readonly seconds?: number;
}): number => (distanceM ?? seconds * UNKNOWN_SPEED_MPS) / 1000;

/** The length of a long run in kilometres, or 0 without a speed for a run on time. */
export const longRunKmOf = ({ totals, values }: MadeWorkout): number =>
  values["km"] ?? Math.round((totals.distanceM ?? 0) / 1000);

/**
 * The path after a week. Only a full week changes the length that the next
 * one starts from, and a week without room for it does not lower that length.
 */
export const nextLongRuns = (path: LongRunPath, week: LongRunWeek, km: number): LongRunPath =>
  isFullWeek(week) && km > 0
    ? { ...path, lastKm: Math.max(path.lastKm, km), highestKm: Math.max(path.highestKm, km) }
    : path;
