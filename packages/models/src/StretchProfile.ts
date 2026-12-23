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

/** The shortest radius of a mean, in metres. Nearer to an end, rounding would decide the mean. */
const MIN_RADIUS_M = 1;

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

/** The longest way between two known altitudes. */
const longestGapM = (samples: ReadonlyArray<ProfileSample>): number => {
  let gap = 0;
  let last = samples[0]?.distanceM ?? 0;
  for (const { distanceM } of samples) {
    gap = Math.max(gap, distanceM - last);
    last = distanceM;
  }
  return gap;
};

/**
 * The area under the straight lines between the samples, from the first sample
 * to each one.
 */
const areasOf = (samples: ReadonlyArray<ProfileSample>): ReadonlyArray<number> => {
  const areas: Array<number> = [];
  let total = 0;
  let last = samples[0];
  for (const sample of samples) {
    if (last !== undefined) {
      const wayM = sample.distanceM - last.distanceM;
      total += (wayM * (sample.elevationM + last.elevationM)) / 2;
    }
    areas.push(total);
    last = sample;
  }
  return areas;
};

/** The area under the lines from the first sample to `atM`. */
const areaTo = (
  samples: ReadonlyArray<ProfileSample>,
  areas: ReadonlyArray<number>,
  atM: number,
): number => {
  let index = 0;
  while (index + 1 < samples.length && (samples[index + 1]?.distanceM ?? Infinity) <= atM) {
    index += 1;
  }
  const from = samples[index];
  const to = samples[index + 1];
  const area = areas[index] ?? 0;
  if (from === undefined || to === undefined) {
    return area;
  }
  const wayM = atM - from.distanceM;
  const slope = (to.elevationM - from.elevationM) / (to.distanceM - from.distanceM);
  return area + wayM * (from.elevationM + (slope * wayM) / 2);
};

const tenths = (value: number): number => Math.round(value * 10) / 10;

/**
 * The elevation profile of a time range of a run, with distances from the
 * start of the range. Each value is the mean over 40 m of the straight lines
 * between the samples, so a gap keeps its slope. The space is equal on both
 * sides of a value, so an end keeps its own height.
 *
 * `null` when the samples do not give the altitude of the whole range: no
 * altitude, no distance, an end without altitude for more than 20 m, or a gap
 * over 50 m and over 10% of the way.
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
  const startM = first.distanceM - fromM;
  const limitM = Math.max(PROFILE_GAP_M, (toM - fromM) * PROFILE_GAP_SHARE);
  if (Math.max(startM, toM - last.distanceM) > PROFILE_STEP_M || longestGapM(samples) > limitM) {
    return null;
  }
  const { distanceM, elevationM } = resampleProfile(samples, PROFILE_STEP_M, PROFILE_POINTS);
  const spanM = last.distanceM - first.distanceM;
  const areas = areasOf(samples);
  const smooth: Array<number> = [];
  const places: Array<number> = [];
  for (const [index, alongM] of distanceM.entries()) {
    const radiusM = Math.min(PROFILE_STEP_M, alongM, spanM - alongM);
    const centerM = first.distanceM + alongM;
    const area =
      areaTo(samples, areas, centerM + radiusM) - areaTo(samples, areas, centerM - radiusM);
    places.push(tenths(startM + alongM));
    smooth.push(radiusM >= MIN_RADIUS_M ? tenths(area / (2 * radiusM)) : (elevationM[index] ?? 0));
  }
  return { distanceM: places, elevationM: smooth };
};

/** The kind of ground of a stretch. */
export type StretchTerrain = "climb" | "descent" | "flat" | "rolling";

/**
 * The terrain of a stretch. A climb has a mean grade of 1% or more, and a
 * descent of -1% or less. A flat stretch has a mean grade inside these limits
 * and a gain below 1% of its distance. The rest goes up and down, so it is
 * rolling: a loop over a hill has a mean grade of 0 and is not flat. `null`
 * without a distance, because the grade then has no meaning.
 */
export const stretchTerrain = (stretch: {
  readonly avgGradePct: number;
  readonly elevationGainM: number;
  readonly distanceM: number;
}): StretchTerrain | null => {
  if (stretch.distanceM <= 0) {
    return null;
  }
  if (stretch.avgGradePct >= TERRAIN_GRADE_PCT) {
    return "climb";
  }
  if (stretch.avgGradePct <= -TERRAIN_GRADE_PCT) {
    return "descent";
  }
  const isHilly = (stretch.elevationGainM / stretch.distanceM) * 100 >= TERRAIN_GRADE_PCT;
  return isHilly ? "rolling" : "flat";
};
