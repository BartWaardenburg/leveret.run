/**
 * The rules that decide which runs a review compares, what is usual for the
 * runner, and which reps of a plan are done
 * (docs/architecture/decisions/0010-models.md).
 */
import { collect } from "./Collect.ts";
import { isOnActiveScale, type RunPowerSource } from "./PowerSource.ts";

/** The planned end of a step: a time, a distance, or neither for a step that the button ends. */
export interface PlannedExtent {
  readonly durationSec: number | null;
  readonly distanceM: number | null;
}

const isSameExtent = (one: PlannedExtent, other: PlannedExtent | undefined): boolean =>
  other !== undefined &&
  (one.durationSec !== null || one.distanceM !== null) &&
  one.durationSec === other.durationSec &&
  one.distanceM === other.distanceM;

/** Tells if `start` holds the first work steps of `work`, or all of them. */
export const isStartOfWork = (
  start: ReadonlyArray<PlannedExtent>,
  work: ReadonlyArray<PlannedExtent>,
): boolean => {
  for (const [index, extent] of start.entries()) {
    if (!isSameExtent(extent, work[index])) {
      return false;
    }
  }
  return true;
};

/**
 * Tells if two workouts are equal: the same number of work steps, each with
 * the same planned time or distance. The targets can differ. A step without a
 * planned time or distance is equal to no step.
 */
export const isEqualWork = (
  one: ReadonlyArray<PlannedExtent>,
  other: ReadonlyArray<PlannedExtent>,
): boolean => one.length > 0 && one.length === other.length && isStartOfWork(one, other);

/** The work steps from which a workout has reps to compare one by one. */
export const MIN_REPS = 2;

/** The equal earlier sessions that a review shows beside the run. */
export const MAX_EQUAL_SESSIONS = 3;

/** The values of a run that decide its comparison. */
export interface ComparedRun {
  readonly startedAt: number;
  readonly family: string | null;
  readonly isRace: boolean;
  readonly powerSource: RunPowerSource;
  readonly distanceM: number;
}

/** The largest difference between two races of one distance, as a share of the distance. */
const RACE_DISTANCE_TOLERANCE = 0.03;

/** Tells if the powers of two runs are on one scale. A source that is not known fits each source. */
export const isOnOneScale = (one: RunPowerSource, other: RunPowerSource): boolean =>
  isOnActiveScale(other, one === "unknown" ? null : one);

/**
 * Tells if two runs are both no race, or both a race of one distance. A review
 * compares a race with no other run, also when the work steps are equal.
 */
export const isSameEvent = (
  run: Pick<ComparedRun, "isRace" | "distanceM">,
  other: Pick<ComparedRun, "isRace" | "distanceM">,
): boolean =>
  other.isRace === run.isRace &&
  (!run.isRace ||
    Math.abs(other.distanceM - run.distanceM) <= RACE_DISTANCE_TOLERANCE * run.distanceM);

/**
 * Tells if a review can compare `run` with `other`: an earlier run of the same
 * family with power on the same scale. A race compares only with a race of the
 * same distance, and the family of a race does not count.
 */
export const isComparableRun = (run: ComparedRun, other: ComparedRun): boolean =>
  other.startedAt < run.startedAt &&
  isSameEvent(run, other) &&
  isOnOneScale(run.powerSource, other.powerSource) &&
  (run.isRace || (run.family !== null && run.family === other.family));

/** The comparable runs that give the usual value, newest first. */
export const USUAL_RUNS = 8;

/** The days before a run whose runs give the usual value. */
export const USUAL_WINDOW_DAYS = 90;

/** The values that a usual value needs. */
export const MIN_USUAL_VALUES = 3;

/** A usual value with the number of values behind it. */
export interface UsualValue {
  readonly value: number | null;
  readonly count: number;
}

/** The median of the finite values, or `null` below `MIN_USUAL_VALUES`. */
export const usualValue = (values: ReadonlyArray<number | null>): UsualValue => {
  const sorted = Float64Array.from(
    collect(values, (value) => (value !== null && Number.isFinite(value) ? value : undefined)),
  ).sort();
  const count = sorted.length;
  const middle = Math.floor(count / 2);
  const high = sorted[middle];
  const low = sorted[count % 2 === 0 ? middle - 1 : middle];
  return {
    value:
      count < MIN_USUAL_VALUES || high === undefined || low === undefined ? null : (low + high) / 2,
    count,
  };
};

/** What the runner did of a planned rep. */
export type RepState = "done" | "cut-short" | "not-done";

/** The share of its planned time or distance from which a rep is done. */
const DONE_SHARE = 0.9;

/**
 * What the runner did of a planned rep. A rep with a planned distance counts
 * its metres, and another rep its seconds. A rep without a planned end is done
 * when the runner started it.
 */
export const repState = (
  planned: PlannedExtent,
  done: { readonly durationSec: number; readonly distanceM: number } | null,
): RepState => {
  if (done === null) {
    return "not-done";
  }
  const [wanted, actual] =
    planned.durationSec === null
      ? [planned.distanceM ?? 0, done.distanceM]
      : [planned.durationSec, done.durationSec];
  return actual >= DONE_SHARE * wanted ? "done" : "cut-short";
};
