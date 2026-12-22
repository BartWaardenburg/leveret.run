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

/** The part of the carried length that a week without a run takes. */
const WEEKLY_LOSS = 0.15;

/** The part of the carried length that keeps it. A deload and a taper week need less, as they ask for less. */
const KEEPS_FROM_SHARE = 0.7;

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
    fullWeeks: Arr.map(Arr.filter(weeks, isFullWeek), (week) => week.start),
  };
};

/**
 * The length of a full week. The way to the cap is spread over the full weeks
 * that are left, so the step grows after a week that was cut.
 */
const fullKm = ({ capKm, fullWeeks, lastKm }: LongRunPath, weekStart: number): number => {
  const weeksLeft = Math.max(1, Arr.filter(fullWeeks, (start) => start >= weekStart).length);
  const step = Math.min(MAX_STEP_KM, Math.max(0, Math.round((capKm - lastKm) / weeksLeft)));
  return lastKm + step;
};

/** The length of the full plan for a week, in whole kilometres and without an adaptation. */
export const fullLongRunKm = (path: LongRunPath, week: CalendarWeek): number => {
  switch (week.role.kind) {
    case "normal":
      return Math.max(FIRST_LONG_KM, fullKm(path, week.start));
    case "deload":
      return Math.floor(path.lastKm * DELOAD_SHARE);
    case "taper":
      return Math.floor(path.highestKm * TAPER_SHARES[week.role.index]);
    case "race":
      return 0;
  }
};

/** A length in whole kilometres. A rounding error does not take a kilometre. */
const wholeKm = (km: number): number => Math.floor(km + 1e-6);

/** The part of a full long run that a week gets. */
const roleShare = ({ role }: Pick<CalendarWeek, "role">): number => {
  switch (role.kind) {
    case "normal":
      return 1;
    case "deload":
      return DELOAD_SHARE;
    case "taper":
      return TAPER_SHARES[role.index];
    case "race":
      return 0;
  }
};

/**
 * The planned length for a week, in whole kilometres. A full long run is never
 * more than one step above the length that the runs of the runner carry.
 */
export const longRunTargetKm = (planKm: number, week: LongRunWeek, carriedKm: number): number => {
  const mostKm = Math.max(FIRST_LONG_KM, carriedKm + MAX_STEP_KM) * roleShare(week);
  return wholeKm(Math.min(planKm, mostKm) * week.factor);
};

/**
 * The length that the runs of the runner carry after a week. It falls smoothly
 * without a run that is long enough to keep it. `lastShare` is the part that
 * the week before it did: the first week of an adaptation then takes nothing.
 */
export const carriedKmAfter = (
  carriedKm: number,
  km: number,
  week: Pick<LongRunWeek, "factor" | "role">,
  lastShare: number,
): number => {
  const enoughKm = carriedKm * roleShare(week) * KEEPS_FROM_SHARE;
  const kept = enoughKm === 0 ? 1 : Math.min(1, km / enoughKm);
  const loss = WEEKLY_LOSS * (1 - kept) * (week.factor < 1 ? 1 - lastShare : 1);
  return Math.max(km, carriedKm * (1 - loss));
};

/** A week before the plan counts as a normal week. */
const WEEK_BEFORE = { role: { kind: "normal", weeksToRace: 0 }, factor: 1 } as const;

/**
 * The length that the runs before a plan carry, from the longest run of each
 * week, oldest first. A week off takes the same part as inside a plan.
 */
export const carriedKmOf = (weeks: ReadonlyArray<number>): number =>
  Arr.reduce(weeks, 0, (carriedKm, km) => carriedKmAfter(carriedKm, km, WEEK_BEFORE, 1));

/** The length for a day that is `daysToRace` days before the race. */
export const limitNearRace = (highestKm: number, km: number, daysToRace: number): number =>
  daysToRace < FULL_LENGTH_UNTIL_DAYS ? Math.min(km, wholeKm(highestKm * TAPER_SHARES[0])) : km;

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
