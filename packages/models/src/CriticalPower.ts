/**
 * Two-parameter critical power model P(t) = W' / t + CP fit by ordinary least squares
 * over best efforts between 2 and 15 minutes in a 90-day rolling window
 * (docs/architecture/decisions/0010-models.md).
 */

import { parseIsoDateToEpochDay } from "./IsoDate.ts";
import type { PowerCurvePoint } from "./PowerCurve.ts";

/** Model version tag stored alongside critical power fits. */
export const CRITICAL_POWER_MODEL_VERSION = "critical-power-v1";

/** Minimum effort duration in seconds included in the two-parameter fit (2 minutes). */
export const CRITICAL_POWER_MIN_DURATION_SECONDS = 120;

/** Maximum effort duration in seconds included in the two-parameter fit (15 minutes). */
export const CRITICAL_POWER_MAX_DURATION_SECONDS = 900;

/** Rolling history window in days used to collect best efforts. */
export const CRITICAL_POWER_WINDOW_DAYS = 90;

/** Minimum number of distinct effort durations required for a fit. */
export const CRITICAL_POWER_MIN_EFFORTS = 3;

/** Maximum allowed standard error of critical power, as a percentage of CP. */
export const CRITICAL_POWER_MAX_STANDARD_ERROR_PCT = 5;

/** Minimum plausible anaerobic work capacity in joules; rejects flat submaximal curves. */
const CRITICAL_POWER_MIN_W_PRIME_JOULES = 1000;

/** Reason a critical power fit is refused. */
export type CriticalPowerRefusalReason =
  | "invalid-date"
  | "too-few-efforts"
  | "degenerate-durations"
  | "non-physical-fit"
  | "standard-error-too-high";

/** Refused critical power fit with a machine-readable reason. */
export interface CriticalPowerInsufficient {
  readonly status: "insufficient";
  readonly reason: CriticalPowerRefusalReason;
  readonly effortCount: number;
  readonly standardErrorPct: number | null;
  readonly modelVersion: string;
}

/** Accepted critical power fit with CP, W', and standard error percentage. */
export interface CriticalPowerFitted {
  readonly status: "fitted";
  readonly cpWatts: number;
  readonly wPrimeJoules: number;
  readonly standardErrorPct: number;
  readonly effortCount: number;
  readonly modelVersion: string;
}

/** Outcome of fitting the two-parameter critical power model. */
export type CriticalPowerResult = CriticalPowerInsufficient | CriticalPowerFitted;

/** A run's power curve tagged with its calendar date (YYYY-MM-DD). */
export interface DatedPowerCurve {
  readonly date: string;
  readonly points: ReadonlyArray<PowerCurvePoint>;
}

const refuseFit = (
  reason: CriticalPowerRefusalReason,
  effortCount: number,
  standardErrorPct: number | null = null,
): CriticalPowerInsufficient => ({
  status: "insufficient",
  reason,
  effortCount,
  standardErrorPct,
  modelVersion: CRITICAL_POWER_MODEL_VERSION,
});

const isEligibleEffort = (effort: PowerCurvePoint): boolean =>
  Number.isFinite(effort.durationSeconds) &&
  Number.isFinite(effort.watts) &&
  effort.durationSeconds >= CRITICAL_POWER_MIN_DURATION_SECONDS &&
  effort.durationSeconds <= CRITICAL_POWER_MAX_DURATION_SECONDS &&
  effort.watts > 0;

const collectBestEfforts = (efforts: ReadonlyArray<PowerCurvePoint>): Map<number, number> => {
  const bestByDuration = new Map<number, number>();
  for (let i = 0; i < efforts.length; i += 1) {
    const effort = efforts[i];
    if (effort === undefined || !isEligibleEffort(effort)) {
      continue;
    }
    const existing = bestByDuration.get(effort.durationSeconds);
    if (existing === undefined || effort.watts > existing) {
      bestByDuration.set(effort.durationSeconds, effort.watts);
    }
  }
  return bestByDuration;
};

interface RegressionData {
  readonly xs: ReadonlyArray<number>;
  readonly ys: ReadonlyArray<number>;
  readonly meanX: number;
  readonly meanY: number;
  readonly sxx: number;
  readonly sxy: number;
}

const computeRegressionMoments = (bestByDuration: Map<number, number>): RegressionData => {
  const xs: Array<number> = [];
  const ys: Array<number> = [];
  let sumX = 0;
  let sumY = 0;

  for (const [durationSeconds, watts] of bestByDuration.entries()) {
    const invDuration = 1 / durationSeconds;
    xs.push(invDuration);
    ys.push(watts);
    sumX += invDuration;
    sumY += watts;
  }

  const n = xs.length;
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = (xs[i] ?? 0) - meanX;
    const dy = (ys[i] ?? 0) - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
  }

  return { xs, ys, meanX, meanY, sxx, sxy };
};

const computeStandardErrorPct = (
  moments: RegressionData,
  cpWatts: number,
  wPrimeJoules: number,
): number => {
  const n = moments.xs.length;
  let sse = 0;
  for (let i = 0; i < n; i += 1) {
    const predicted = cpWatts + wPrimeJoules * (moments.xs[i] ?? 0);
    const residual = (moments.ys[i] ?? 0) - predicted;
    sse += residual * residual;
  }
  const residualStdError = Math.sqrt(sse / (n - 2));
  const cpStdErrorWatts =
    residualStdError * Math.sqrt(1 / n + (moments.meanX * moments.meanX) / moments.sxx);
  return (cpStdErrorWatts / cpWatts) * 100;
};

/**
 * Fit the two-parameter critical power model P(t) = W' / t + CP by ordinary least squares
 * to best mean powers in [120, 900] seconds.
 */
export const fitCriticalPower = (efforts: ReadonlyArray<PowerCurvePoint>): CriticalPowerResult => {
  const bestByDuration = collectBestEfforts(efforts);
  const n = bestByDuration.size;
  if (n < CRITICAL_POWER_MIN_EFFORTS) {
    return refuseFit("too-few-efforts", n);
  }

  const moments = computeRegressionMoments(bestByDuration);
  if (!Number.isFinite(moments.sxx) || moments.sxx <= 0) {
    return refuseFit("degenerate-durations", n);
  }

  const wPrimeJoules = moments.sxy / moments.sxx;
  const cpWatts = moments.meanY - wPrimeJoules * moments.meanX;
  const isPhysical =
    Number.isFinite(cpWatts) &&
    Number.isFinite(wPrimeJoules) &&
    cpWatts > 0 &&
    wPrimeJoules >= CRITICAL_POWER_MIN_W_PRIME_JOULES;
  if (!isPhysical) {
    return refuseFit("non-physical-fit", n);
  }

  const standardErrorPct = computeStandardErrorPct(moments, cpWatts, wPrimeJoules);
  if (
    !Number.isFinite(standardErrorPct) ||
    standardErrorPct > CRITICAL_POWER_MAX_STANDARD_ERROR_PCT
  ) {
    return refuseFit(
      "standard-error-too-high",
      n,
      Number.isFinite(standardErrorPct) ? standardErrorPct : null,
    );
  }

  return {
    status: "fitted",
    cpWatts,
    wPrimeJoules,
    standardErrorPct,
    effortCount: n,
    modelVersion: CRITICAL_POWER_MODEL_VERSION,
  };
};

/**
 * Tells if the window that ends on `lastDay` holds `day`, both as epoch days.
 * The window holds its last day and the `windowDays` days before it. This is
 * the one definition for critical power, the prediction and the back-test.
 */
export const isInCriticalPowerWindow = (
  day: number,
  lastDay: number,
  windowDays: number = CRITICAL_POWER_WINDOW_DAYS,
): boolean => day <= lastDay && lastDay - day <= windowDays;

const isDateWithinWindow = (date: string, asOfDay: number, windowDays: number): boolean => {
  const runDay = parseIsoDateToEpochDay(date);
  return runDay !== null && isInCriticalPowerWindow(runDay, asOfDay, windowDays);
};

/**
 * Fit critical power from dated run power curves within the 90-day rolling window
 * ending on asOfDate (inclusive).
 */
export const fitCriticalPowerFromWindow = (
  runs: ReadonlyArray<DatedPowerCurve>,
  asOfDate: string,
  windowDays: number = CRITICAL_POWER_WINDOW_DAYS,
): CriticalPowerResult => {
  const asOfDay = parseIsoDateToEpochDay(asOfDate);
  if (asOfDay === null || !Number.isFinite(windowDays) || windowDays < 0) {
    return refuseFit("invalid-date", 0);
  }

  const collected: Array<PowerCurvePoint> = [];
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (run !== undefined && isDateWithinWindow(run.date, asOfDay, windowDays)) {
      for (let j = 0; j < run.points.length; j += 1) {
        const point = run.points[j];
        if (point !== undefined) {
          collected.push(point);
        }
      }
    }
  }

  return fitCriticalPower(collected);
};
