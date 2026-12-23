/**
 * The ground of a Personal Stretch: its elevation profile from the samples of
 * a run, and the kind of terrain from its grade and its gain.
 */
import { type ElevationColumns, type ProfileSample, resampleProfile } from "./Route.ts";
import type { StretchRange } from "./Stretch.ts";

/** The shortest distance between two samples of a profile, in metres. */
const PROFILE_STEP_M = 20;

/** The most samples of a profile. */
const PROFILE_POINTS = 101;

/** The longest way without an altitude that a profile bridges, in metres. */
const PROFILE_GAP_M = 50;

/** The part of the way that a profile can bridge at one place. */
const PROFILE_GAP_SHARE = 0.1;

/**
 * The mean grade in percent from which a stretch is a climb or a descent. A
 * gain of this share of the distance also ends a flat stretch.
 */
export const TERRAIN_GRADE_PCT = 1;

/** The sample columns of a run that give a profile. */
export interface ProfileColumns {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly distanceM: ReadonlyArray<number | null>;
  readonly altitudeM: ReadonlyArray<number | null>;
}

/** The distances of the samples in a range, and the samples of them with an altitude. */
const samplesIn = (
  { altitudeM, distanceM, elapsedSec }: ProfileColumns,
  range: StretchRange,
): {
  readonly fromM: number;
  readonly toM: number;
  readonly samples: ReadonlyArray<ProfileSample>;
} => {
  const samples: Array<ProfileSample> = [];
  let fromM = Infinity;
  let toM = -Infinity;
  for (const [index, sec] of elapsedSec.entries()) {
    const distance = distanceM[index] ?? Number.NaN;
    const isInside = sec >= range.startSec && sec <= range.endSec;
    if (isInside && Number.isFinite(distance) && distance >= toM) {
      fromM = Math.min(fromM, distance);
      toM = distance;
      const altitude = altitudeM[index] ?? Number.NaN;
      if (Number.isFinite(altitude)) {
        samples.push({ distanceM: distance, elevationM: altitude });
      }
    }
  }
  return { fromM, toM, samples };
};

/** The longest way between two known altitudes, or between one and an end. */
const longestGapM = (samples: ReadonlyArray<ProfileSample>, fromM: number, toM: number): number => {
  let gap = 0;
  let last = fromM;
  for (const { distanceM } of samples) {
    gap = Math.max(gap, distanceM - last);
    last = distanceM;
  }
  return Math.max(gap, toM - last);
};

/**
 * The mean elevation of the samples around a place. The space is equal on both
 * sides, so a slope does not change the value, and an end keeps its own height.
 */
const meanAround = (
  samples: ReadonlyArray<ProfileSample>,
  centerM: number,
  radiusM: number,
): number | null => {
  let total = 0;
  let count = 0;
  for (const { distanceM, elevationM } of samples) {
    if (Math.abs(distanceM - centerM) <= radiusM) {
      total += elevationM;
      count += 1;
    }
  }
  return count === 0 ? null : total / count;
};

const tenths = (value: number): number => Math.round(value * 10) / 10;

/**
 * The elevation profile of a time range of a run, smoothed over 40 m, from the
 * start of the range. `null` when the samples do not give the altitude of the
 * whole range: no altitude, no distance, or a gap over 50 m and over 10% of the way.
 */
export const stretchProfile = (
  columns: ProfileColumns,
  range: StretchRange,
): ElevationColumns | null => {
  const { fromM, samples, toM } = samplesIn(columns, range);
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined || last.distanceM <= first.distanceM) {
    return null;
  }
  const limitM = Math.max(PROFILE_GAP_M, (toM - fromM) * PROFILE_GAP_SHARE);
  if (longestGapM(samples, fromM, toM) > limitM) {
    return null;
  }
  const { distanceM, elevationM } = resampleProfile(samples, PROFILE_STEP_M, PROFILE_POINTS);
  const spanM = last.distanceM - first.distanceM;
  const smooth: Array<number> = [];
  for (const [index, alongM] of distanceM.entries()) {
    const radiusM = Math.min(PROFILE_STEP_M, alongM, spanM - alongM);
    const mean = meanAround(samples, first.distanceM + alongM, Math.max(0, radiusM));
    smooth.push(mean === null ? (elevationM[index] ?? first.elevationM) : tenths(mean));
  }
  return { distanceM, elevationM: smooth };
};

/** The kind of ground of a stretch. */
export type StretchTerrain = "climb" | "descent" | "flat" | "rolling";

/**
 * The terrain of a stretch. A climb has a mean grade of 1% or more, and a
 * descent of -1% or less. A flat stretch has a mean grade inside these limits
 * and a gain below 1% of its distance. The rest goes up and down, so it is
 * rolling: a loop over a hill has a mean grade of 0 and is not flat.
 */
export const stretchTerrain = (stretch: {
  readonly avgGradePct: number;
  readonly elevationGainM: number;
  readonly distanceM: number;
}): StretchTerrain => {
  if (stretch.avgGradePct >= TERRAIN_GRADE_PCT) {
    return "climb";
  }
  if (stretch.avgGradePct <= -TERRAIN_GRADE_PCT) {
    return "descent";
  }
  const isHilly =
    stretch.distanceM > 0 &&
    (stretch.elevationGainM / stretch.distanceM) * 100 >= TERRAIN_GRADE_PCT;
  return isHilly ? "rolling" : "flat";
};
