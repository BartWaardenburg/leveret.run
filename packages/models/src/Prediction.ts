/**
 * The finish time of a race from critical power and the runner's own speed
 * per watt, with a range, and the Riegel and Daniels values as references
 * (docs/architecture/decisions/0010-models.md).
 */

import { collect } from "./Collect.ts";
import { isInCriticalPowerWindow } from "./CriticalPower.ts";
import { parseIsoDateToEpochDay } from "./IsoDate.ts";
import { tenKmPowerShare } from "./RacePowerTable.ts";

/** Model version tag stored alongside predictions. */
export const PREDICTION_MODEL_VERSION = "prediction-v1";

/** The number of own races from which the range uses their errors. */
export const MIN_OWN_RACES = 5;

/** The shortest race distance with a prediction, in meters. */
export const MIN_RACE_DISTANCE_M = 3000;

/** The longest race distance with a prediction, in meters. */
export const MAX_RACE_DISTANCE_M = 50_000;

/** The shortest run that gives a speed per watt, in seconds. */
const MIN_ECONOMY_SECONDS = 1200;

/** The lowest share of critical power of a run that is close to race effort. */
const MIN_ECONOMY_CP_SHARE = 0.7;

/** The fewest runs that give a speed per watt. */
const MIN_ECONOMY_RUNS = 3;

/** The exponent of Riegel for the time over the distance (ADR 0010). */
const RIEGEL_EXPONENT = 1.06;

/**
 * The longest distance of the half marathon class, in meters. It is above
 * 21,097.5 m because runners enter 21.1 km for a half marathon, and the
 * published table also uses 21,100 m.
 */
const HALF_MARATHON_CLASS_M = 21_100;

/** The published numbers that the race power table does not give. */
export interface PredictionCalibration {
  /** The power for a 10 km race as a share of critical power. */
  readonly tenKmShareOfCp: number;
  /** The error of a race prediction as a share of the time, by distance class. */
  readonly publishedErrorShare: {
    readonly toHalfMarathon: number;
    readonly aboveHalfMarathon: number;
  };
}

/** A version of the model with its published numbers. Other numbers need another version. */
export interface PredictionModel {
  readonly version: string;
  readonly calibration: PredictionCalibration;
}

/**
 * The model that the server runs.
 *
 * `tenKmShareOfCp` is a choice of the model that two published sources
 * support, both read on 2026-12-22. It does not say that the 10 km power
 * equals critical power for each runner:
 * - https://scientifictriathlon.com/tts143/ gives the rows of the race power
 *   table as "% of FTP (or 10k power)", with 10 km at 100 %.
 * - https://www.triathlete.com/training/why-and-how-to-run-with-a-power-meter/
 *   gives the ranges of Palladino in percent of CP/FTP for a fresh race: 10 km
 *   100 to 104, half marathon 94 to 98, marathon 88 to 93.
 *
 * `publishedErrorShare` comes from the open data of Vickers and Vertosick
 * 2016, https://doi.org/10.1186/s13102-016-0052-y, Additional file 2, read on
 * 2026-12-22. It is the 80 % quantile of `|actual / predicted - 1|`. Riegel
 * predicts each race from the longest shorter race of the same runner:
 * - 0.0825 for 10 km, 10 miles and the half marathon;
 * - 0.1203 for the marathon.
 *
 * These are the errors of a prediction from race to race on the data of 2303
 * runners, and not the errors of this model. They hold until the runner has
 * `MIN_OWN_RACES` own races.
 */
export const PREDICTION_MODEL: PredictionModel = {
  version: PREDICTION_MODEL_VERSION,
  calibration: {
    tenKmShareOfCp: 1,
    publishedErrorShare: { toHalfMarathon: 0.08, aboveHalfMarathon: 0.12 },
  },
};

/** A run that can give a speed per watt. */
export interface EconomyRun {
  /** The calendar day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly durationSec: number;
  readonly averagePowerW: number;
  readonly averageSpeedMps: number;
}

/** The best time over a distance in one run. */
export interface RaceEffort {
  readonly date: string;
  readonly distanceM: number;
  readonly seconds: number;
}

/** What a prediction needs to know of the runner. */
export interface PredictionInput {
  /** The day of the prediction. Later runs and efforts do not count. */
  readonly asOf: string;
  readonly distanceM: number;
  readonly cpWatts: number | null;
  readonly runs: ReadonlyArray<EconomyRun>;
  readonly efforts: ReadonlyArray<RaceEffort>;
  /** The errors of this model on earlier races, each as `ln(actual / predicted)`. */
  readonly ownErrors: ReadonlyArray<number>;
}

/** Why the model gives no prediction. */
export type PredictionRefusal = "distance-out-of-range" | "no-cp" | "too-few-runs";

/** Where the range of a prediction comes from. */
export type PredictionRangeSource = "own-races" | "published";

/** The two reference values. They do not change the main value. */
export interface ReferenceTimes {
  /** `null` without an effort from 3 km to below the race distance. */
  readonly riegelSeconds: number | null;
  readonly danielsSeconds: number | null;
}

/** A predicted race time with its range. */
export interface Prediction extends ReferenceTimes {
  readonly status: "predicted";
  readonly seconds: number;
  /** The fast end of the range. */
  readonly lowSeconds: number;
  /** The slow end of the range. */
  readonly highSeconds: number;
  readonly powerWatts: number;
  /** Meters per second for each watt. */
  readonly speedPerWatt: number;
  readonly rangeSource: PredictionRangeSource;
}

/** A refused prediction with its reason. */
interface PredictionRefused {
  readonly status: "refused";
  readonly reason: PredictionRefusal;
}

const ascending = (values: ReadonlyArray<number>): ReadonlyArray<number> =>
  [...values].sort((a, b) => a - b);

/** The value at a share of the values, by linear interpolation. `null` without values. */
export const quantile = (values: ReadonlyArray<number>, share: number): number | null => {
  const sorted = ascending(values);
  const position = share * (sorted.length - 1);
  const low = sorted[Math.floor(position)];
  const high = sorted[Math.ceil(position)];
  return low === undefined || high === undefined
    ? null
    : low + (position - Math.floor(position)) * (high - low);
};

const isPositive = (value: number): boolean => Number.isFinite(value) && value > 0;

/** Tells if the model predicts a race over this distance. */
export const isPredictedDistance = (distanceM: number): boolean =>
  distanceM >= MIN_RACE_DISTANCE_M && distanceM <= MAX_RACE_DISTANCE_M;

/** Tells if a day is in the window that ends on `asOfDay`. */
const inWindow = (date: string, asOfDay: number): boolean => {
  const day = parseIsoDateToEpochDay(date);
  return day !== null && isInCriticalPowerWindow(day, asOfDay);
};

/**
 * The median speed per watt of the runs near race effort. With fewer than 3
 * of them, all runs of the window count. `null` with fewer than 3 in total.
 */
const speedPerWattOf = (
  runs: ReadonlyArray<EconomyRun>,
  asOfDay: number,
  cpWatts: number,
): number | null => {
  const usable = collect(runs, (run) =>
    run.durationSec >= MIN_ECONOMY_SECONDS &&
    isPositive(run.averagePowerW) &&
    isPositive(run.averageSpeedMps) &&
    inWindow(run.date, asOfDay)
      ? run
      : undefined,
  );
  const near = collect(usable, (run) =>
    run.averagePowerW / cpWatts >= MIN_ECONOMY_CP_SHARE ? run : undefined,
  );
  const chosen = near.length >= MIN_ECONOMY_RUNS ? near : usable;
  return chosen.length < MIN_ECONOMY_RUNS
    ? null
    : quantile(
        collect(chosen, (run) => run.averageSpeedMps / run.averagePowerW),
        0.5,
      );
};

/** The time over `distanceM` from a time over another distance, by Riegel. */
export const riegelSeconds = (effort: Omit<RaceEffort, "date">, distanceM: number): number =>
  effort.seconds * (distanceM / effort.distanceM) ** RIEGEL_EXPONENT;

/** The Daniels value of a race: the oxygen cost of the speed over the share of the maximum. */
export const danielsValue = (distanceM: number, seconds: number): number => {
  const minutes = seconds / 60;
  const speed = distanceM / minutes;
  const cost = -4.6 + 0.182258 * speed + 0.000104 * speed * speed;
  const share =
    0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);
  return cost / share;
};

/** The fastest and the slowest mean speed of the Daniels solve, in meters per second. */
const DANIELS_SPEEDS_MPS = { fast: 12, slow: 0.8 } as const;

/** The time over `distanceM` with the Daniels value of another effort, or `null` without one. */
export const danielsSeconds = (
  effort: Omit<RaceEffort, "date">,
  distanceM: number,
): number | null => {
  const value = danielsValue(effort.distanceM, effort.seconds);
  let fast = distanceM / DANIELS_SPEEDS_MPS.fast;
  let slow = distanceM / DANIELS_SPEEDS_MPS.slow;
  if (danielsValue(distanceM, fast) < value || danielsValue(distanceM, slow) > value) {
    return null;
  }
  for (let step = 0; step < 50; step += 1) {
    const middle = (fast + slow) / 2;
    if (danielsValue(distanceM, middle) > value) {
      fast = middle;
    } else {
      slow = middle;
    }
  }
  return (fast + slow) / 2;
};

/** Tells if an effort is a reference for a race: from 3 km to below the race distance, in the window. */
const isReferenceEffort = (effort: RaceEffort, raceDistanceM: number, asOfDay: number): boolean =>
  effort.distanceM >= MIN_RACE_DISTANCE_M &&
  effort.distanceM < raceDistanceM &&
  isPositive(effort.seconds) &&
  inWindow(effort.date, asOfDay);

/** The reference values from the effort that gives the fastest Riegel time. */
const referenceTimes = (input: PredictionInput, asOfDay: number): ReferenceTimes => {
  let best: { readonly effort: RaceEffort; readonly seconds: number } | null = null;
  for (const effort of input.efforts) {
    if (!isReferenceEffort(effort, input.distanceM, asOfDay)) {
      continue;
    }
    const seconds = riegelSeconds(effort, input.distanceM);
    if (best === null || seconds < best.seconds) {
      best = { effort, seconds };
    }
  }
  return best === null
    ? { riegelSeconds: null, danielsSeconds: null }
    : {
        riegelSeconds: best.seconds,
        danielsSeconds: danielsSeconds(best.effort, input.distanceM),
      };
};

/**
 * The range around a predicted time. It always holds the time itself, also
 * when all own races were slower or all were faster than their predictions.
 */
const rangeOf = (
  seconds: number,
  distanceM: number,
  ownErrors: ReadonlyArray<number>,
  calibration: PredictionCalibration,
): Pick<Prediction, "lowSeconds" | "highSeconds" | "rangeSource"> => {
  if (ownErrors.length >= MIN_OWN_RACES) {
    return {
      lowSeconds: seconds * Math.exp(Math.min(0, quantile(ownErrors, 0.1) ?? 0)),
      highSeconds: seconds * Math.exp(Math.max(0, quantile(ownErrors, 0.9) ?? 0)),
      rangeSource: "own-races",
    };
  }
  const { aboveHalfMarathon, toHalfMarathon } = calibration.publishedErrorShare;
  const share = distanceM <= HALF_MARATHON_CLASS_M ? toHalfMarathon : aboveHalfMarathon;
  return {
    lowSeconds: seconds * (1 - share),
    highSeconds: seconds * (1 + share),
    rangeSource: "published",
  };
};

const refused = (reason: PredictionRefusal): PredictionRefused => ({ status: "refused", reason });

/** The share of critical power that the runner holds for a race distance. */
const raceShareOfCp = (distanceM: number, calibration: PredictionCalibration): number =>
  calibration.tenKmShareOfCp * tenKmPowerShare(distanceM);

/** Predicts the time of a race over `distanceM` on the day `asOf`. */
export const predictRace = (
  input: PredictionInput,
  model: PredictionModel = PREDICTION_MODEL,
): Prediction | PredictionRefused => {
  const { cpWatts, distanceM } = input;
  const asOfDay = parseIsoDateToEpochDay(input.asOf);
  if (!isPredictedDistance(distanceM)) {
    return refused("distance-out-of-range");
  }
  if (cpWatts === null || !isPositive(cpWatts)) {
    return refused("no-cp");
  }
  const speedPerWatt = asOfDay === null ? null : speedPerWattOf(input.runs, asOfDay, cpWatts);
  if (asOfDay === null || speedPerWatt === null) {
    return refused("too-few-runs");
  }
  const powerWatts = cpWatts * raceShareOfCp(distanceM, model.calibration);
  const seconds = distanceM / (speedPerWatt * powerWatts);
  return {
    status: "predicted",
    seconds,
    powerWatts,
    speedPerWatt,
    ...rangeOf(seconds, distanceM, input.ownErrors, model.calibration),
    ...referenceTimes(input, asOfDay),
  };
};

/** The critical power that gives a target time at the current speed per watt, or `null` for a value that is not positive. */
export const requiredCpWatts = (
  distanceM: number,
  targetSeconds: number,
  speedPerWatt: number,
  calibration: PredictionCalibration,
): number | null =>
  isPositive(distanceM) && isPositive(targetSeconds) && isPositive(speedPerWatt)
    ? distanceM / (speedPerWatt * raceShareOfCp(distanceM, calibration) * targetSeconds)
    : null;
