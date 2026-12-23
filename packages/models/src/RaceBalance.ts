/**
 * The W' of a runner along a race plan: how much is left at the end of each
 * split, where it is empty, and the shortest time that it holds
 * (docs/architecture/decisions/0010-models.md).
 *
 * Above critical power the W' drains by the watts above it. Below critical
 * power it recovers with the time constant of Skiba 2012. At critical power it
 * stays. The check of a workout in `packages/workouts/src/Validation.ts` has
 * the same rule.
 */

/** The two values of the critical power model. */
export interface RaceRunner {
  readonly cpWatts: number;
  readonly wPrimeJoules: number;
}

/** A part of a race with its power as a share of the mean race power. */
export interface RacePart {
  readonly distanceM: number;
  readonly share: number;
}

/** A part of a race at a constant power. */
export interface PacedSplit {
  readonly distanceM: number;
  readonly seconds: number;
  readonly powerWatts: number;
}

/** The W' along a race plan. */
export interface RaceBalance {
  /** The W' at the end of each split. It stays 0 after the W' is empty. */
  readonly leftJoules: ReadonlyArray<number>;
  /** The distance where the W' is empty before the finish, or `null`. */
  readonly emptyAtM: number | null;
}

/** The smallest shortage that counts, in joules. It covers the rounding of a sum. */
const SHORTAGE_J = 1e-6;

/** The largest error of the shortest time, in seconds. */
const TIME_TOLERANCE_SECONDS = 0.01;

/**
 * The most steps of one search. The steps halve a time, so a race of real
 * length needs fewer. The time of a race without a real length can be too
 * large for the tolerance, and its search ends here.
 */
const SEARCH_STEPS = 200;

const isPositive = (value: number): boolean => Number.isFinite(value) && value > 0;

/** Tells if a race has a part, and if each part has a distance and a share of the power. */
const isRace = (parts: ReadonlyArray<RacePart>): boolean => {
  for (const { distanceM, share } of parts) {
    if (!isPositive(distanceM) || !isPositive(share)) {
      return false;
    }
  }
  return parts.length > 0;
};

/** The distance of the parts, with each part divided by its share of the power. */
const weightedMetres = (parts: ReadonlyArray<RacePart>): number => {
  let sum = 0;
  for (const { distanceM, share } of parts) {
    sum += distanceM / share;
  }
  return sum;
};

/**
 * The splits of a race in a total time. The speed of a split is its power
 * times the speed per watt, so the shares set the times of the splits. There
 * is no split when a part has no positive distance or no positive share.
 */
export const paceRace = (
  parts: ReadonlyArray<RacePart>,
  totalSeconds: number,
  speedPerWatt: number,
): ReadonlyArray<PacedSplit> => {
  if (!isRace(parts) || !isPositive(totalSeconds) || !isPositive(speedPerWatt)) {
    return [];
  }
  const weighted = weightedMetres(parts);
  const splits: Array<PacedSplit> = [];
  for (const { distanceM, share } of parts) {
    const seconds = (distanceM / share / weighted) * totalSeconds;
    splits.push({ distanceM, seconds, powerWatts: distanceM / seconds / speedPerWatt });
  }
  return splits;
};

/** The time constant of the recovery at a power below critical power, in seconds. */
const recoverySeconds = (belowWatts: number): number => 546 * Math.exp(-0.01 * belowWatts) + 316;

/**
 * The W' at each split end of a race plan that starts with a full W'. A W'
 * that is not a positive number counts as empty.
 */
export const raceBalance = (
  splits: ReadonlyArray<PacedSplit>,
  { cpWatts, wPrimeJoules }: RaceRunner,
): RaceBalance => {
  const leftJoules: Array<number> = [];
  const full = isPositive(wPrimeJoules) ? wPrimeJoules : 0;
  let left = full;
  let covered = 0;
  let emptyAtM: number | null = null;
  for (const { distanceM, seconds, powerWatts } of splits) {
    const above = powerWatts - cpWatts;
    if (emptyAtM === null && above > 0) {
      const after = left - above * seconds;
      if (after < -SHORTAGE_J) {
        emptyAtM = covered + distanceM * (left / (above * seconds));
      }
      left = Math.max(0, after);
    } else if (emptyAtM === null && above < 0) {
      left = full - (full - left) * Math.exp(-seconds / recoverySeconds(-above));
    }
    leftJoules.push(left);
    covered += distanceM;
  }
  return { leftJoules, emptyAtM };
};

/**
 * The shortest race time, in seconds, for which the W' lasts to the finish.
 * `null` without a critical power, a speed per watt or a part, for a W' below
 * 0, and for a part without a positive distance or a positive share.
 */
export const heldRaceSeconds = (
  parts: ReadonlyArray<RacePart>,
  speedPerWatt: number,
  runner: RaceRunner,
): number | null => {
  const { cpWatts, wPrimeJoules } = runner;
  if (
    !isRace(parts) ||
    !isPositive(speedPerWatt) ||
    !isPositive(cpWatts) ||
    !(Number.isFinite(wPrimeJoules) && wPrimeJoules >= 0)
  ) {
    return null;
  }
  let highestShare = 0;
  for (const { share } of parts) {
    highestShare = Math.max(highestShare, share);
  }
  const isHeld = (seconds: number): boolean =>
    raceBalance(paceRace(parts, seconds, speedPerWatt), runner).emptyAtM === null;
  // In the slow time no split is above critical power, so the W' stays full.
  let slow = (weightedMetres(parts) * highestShare) / (cpWatts * speedPerWatt);
  if (!isPositive(slow)) {
    return null;
  }
  let fast = slow / 2;
  for (
    let step = 0;
    step < SEARCH_STEPS && fast > TIME_TOLERANCE_SECONDS && isHeld(fast);
    step += 1
  ) {
    slow = fast;
    fast /= 2;
  }
  for (let step = 0; step < SEARCH_STEPS && slow - fast > TIME_TOLERANCE_SECONDS; step += 1) {
    const middle = (slow + fast) / 2;
    if (isHeld(middle)) {
      slow = middle;
    } else {
      fast = middle;
    }
  }
  return slow;
};
