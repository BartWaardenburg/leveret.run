/**
 * The bands of the colour lenses of a route. A lens gives each sample one of
 * five steps, or no step for a sample without a value. `target` is not here:
 * it uses the tones of the workout steps.
 */
import type { RouteLens } from "@leveret/tokens/mapTheme";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { finiteOrNull } from "./number.ts";

/** A lens that colours the route by a value of each sample. */
export type ValueLens = Exclude<RouteLens, "target">;

type Column = ReadonlyArray<number | null | undefined>;

/** The columns of a run that the lenses read. A pace lens reads the speed. */
export interface LensColumns {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly powerW: Column;
  readonly heartRateBpm: Column;
  readonly speedMps: Column;
  readonly distanceM: Column;
  readonly altitudeM: Column;
}

/** The step of each sample from 0 to 4, and the four values between the steps. */
export interface LensBands {
  readonly steps: ReadonlyArray<number | null>;
  readonly breaks: ReadonlyArray<number>;
  /** `percent` is a share of CP, `value` is the unit of the column, and `grade` is a percent of rise. */
  readonly unit: "percent" | "value" | "grade";
}

/** The CP of the run and the zone boundaries of the settings. */
export interface LensZones {
  readonly cpWatts: number | null;
  readonly boundariesPct: ReadonlyArray<number>;
}

/** The steps of each value lens. */
const STEPS = 5;

/** The time of the mean of a value lens, in seconds. */
const MEAN_SECONDS = 10;

/** The shortest way over which a grade counts, in metres. */
const GRADE_WINDOW_M = 30;

/** The grades between the five steps of the grade lens, in percent. */
const GRADE_BREAKS = [-5, -2, 2, 5];

/** Below this speed the runner stands, so the sample has no pace. */
const MIN_SPEED_MPS = 0.5;

/** A mean without the last digits, so that equal samples keep equal means. */
const rounded = (value: number): number => Math.round(value * 1e6) / 1e6;

/** The mean of the samples in the 10 seconds around each sample. A missing sample stays missing. */
export const centredMean = (
  elapsedSec: ReadonlyArray<number>,
  values: Column,
): ReadonlyArray<number | null> => {
  let from = 0;
  return Arr.map(elapsedSec, (second, index) => {
    while ((elapsedSec[from] ?? second) < second - MEAN_SECONDS / 2) {
      from += 1;
    }
    if (finiteOrNull(values[index]) === null) {
      return null;
    }
    let sum = 0;
    let count = 0;
    for (let at = from; (elapsedSec[at] ?? Infinity) < second + MEAN_SECONDS / 2; at += 1) {
      const value = finiteOrNull(values[at]);
      sum += value ?? 0;
      count += value === null ? 0 : 1;
    }
    return count === 0 ? null : rounded(sum / count);
  });
};

/** The four values that split the samples into fifths, or no value without a sample. */
const fifths = (values: ReadonlyArray<number | null>): ReadonlyArray<number> => {
  const sorted = Arr.sort(
    Arr.filter(values, (value) => value !== null),
    Order.Number,
  );
  return Arr.flatMap(Arr.range(1, STEPS - 1), (step) => {
    const value = sorted[Math.ceil((step * sorted.length) / STEPS) - 1];
    return value === undefined ? [] : [value];
  });
};

const inFifths = (values: ReadonlyArray<number | null>): LensBands => {
  const breaks = fifths(values);
  return {
    steps: Arr.map(values, (value) =>
      value === null ? null : Arr.filter(breaks, (limit) => value > limit).length,
    ),
    breaks,
    unit: "value",
  };
};

/**
 * The grade at each sample in percent: the rise over the way of a window of
 * at least 30 m around it. A window at an end of the run moves inwards.
 */
export const windowGrades = (
  distanceM: Column,
  altitudeM: Column,
): ReadonlyArray<number | null> => {
  const known = Arr.flatMap(distanceM, (distance, index) => {
    const metres = finiteOrNull(distance);
    const altitude = finiteOrNull(altitudeM[index]);
    return metres === null || altitude === null ? [] : [{ index, metres, altitude }];
  });
  const grades: Array<number | null> = Arr.map(distanceM, () => null);
  const start = known[0];
  const end = known[known.length - 1];
  if (start === undefined || end === undefined) {
    return grades;
  }
  const latest = end.metres - GRADE_WINDOW_M;
  let from = 0;
  let to = 0;
  for (const { index, metres } of known) {
    const low = Math.max(start.metres, Math.min(metres - GRADE_WINDOW_M / 2, latest));
    while ((known[from + 1]?.metres ?? Infinity) <= low) {
      from += 1;
    }
    const first = known[from] ?? start;
    while (to < known.length - 1 && (known[to]?.metres ?? 0) < low + GRADE_WINDOW_M) {
      to += 1;
    }
    const last = known[to] ?? end;
    const way = last.metres - first.metres;
    grades[index] = way >= GRADE_WINDOW_M ? ((last.altitude - first.altitude) / way) * 100 : null;
  }
  return grades;
};

/** The step of a grade. A grade on a break belongs to the step nearer to flat. */
const gradeStep = (grade: number): number =>
  Arr.filter(GRADE_BREAKS, (limit) => (limit < 0 ? grade >= limit : grade > limit)).length;

const stepsOf = (grades: ReadonlyArray<number | null>): ReadonlyArray<number | null> =>
  Arr.map(grades, (grade) => (grade === null ? null : gradeStep(grade)));

/** The step of the grade at each sample from 0 to 4, or `null` for a route that is too short for a grade. */
export const gradeSteps = (distanceM: Column, altitudeM: Column): ReadonlyArray<number | null> =>
  stepsOf(windowGrades(distanceM, altitudeM));

/** The power in the zones of the settings, or in fifths without a CP or with another number of zones. */
const powerBands = (
  values: ReadonlyArray<number | null>,
  { cpWatts, boundariesPct }: LensZones,
): LensBands =>
  cpWatts === null || cpWatts <= 0 || boundariesPct.length !== STEPS - 1
    ? inFifths(values)
    : {
        steps: Arr.map(values, (watts) =>
          watts === null
            ? null
            : Arr.filter(boundariesPct, (limit) => (watts / cpWatts) * 100 >= limit).length,
        ),
        breaks: boundariesPct,
        unit: "percent",
      };

/** The value of each sample that a lens colours: a mean of 10 seconds, or a grade. */
const lensValues = (lens: ValueLens, columns: LensColumns): ReadonlyArray<number | null> => {
  switch (lens) {
    case "power":
      return centredMean(columns.elapsedSec, columns.powerW);
    case "pace":
      return Arr.map(centredMean(columns.elapsedSec, columns.speedMps), (speed) =>
        speed === null || speed < MIN_SPEED_MPS ? null : speed,
      );
    case "heartRate":
      return centredMean(columns.elapsedSec, columns.heartRateBpm);
    case "grade":
      return windowGrades(columns.distanceM, columns.altitudeM);
  }
};

/** The bands of a value lens over the samples of a run. */
export const lensBands = (lens: ValueLens, columns: LensColumns, zones: LensZones): LensBands => {
  const values = lensValues(lens, columns);
  switch (lens) {
    case "power":
      return powerBands(values, zones);
    case "pace":
    case "heartRate":
      return inFifths(values);
    case "grade":
      return {
        steps: stepsOf(values),
        breaks: GRADE_BREAKS,
        unit: "grade",
      };
  }
};

const LENS_ORDER: ReadonlyArray<RouteLens> = ["target", "power", "pace", "heartRate", "grade"];

/** The lenses that colour a sample of the run, in the order of the picker. */
export const shownLenses = (columns: LensColumns, hasSteps: boolean): ReadonlyArray<RouteLens> =>
  Arr.filter(LENS_ORDER, (lens) =>
    lens === "target" ? hasSteps : Arr.some(lensValues(lens, columns), (value) => value !== null),
  );
