/**
 * Power curve of a run: best mean power across log-spaced durations
 * from 1 Hz power samples (docs/architecture/decisions/0010-models.md).
 */

/** Model version tag stored alongside computed power curves. */
export const POWER_CURVE_MODEL_VERSION = "power-curve-v2";

/** Default target count of log-spaced durations in a power curve. */
export const DEFAULT_POWER_CURVE_DURATION_COUNT = 100;

/** A single duration-power point on a run power curve. */
export interface PowerCurvePoint {
  readonly durationSeconds: number;
  readonly watts: number;
}

/** Computed power curve for a single run. */
export interface PowerCurveResult {
  readonly modelVersion: string;
  readonly points: ReadonlyArray<PowerCurvePoint>;
}

interface PrefixTables {
  readonly sumPrefix: Float64Array;
  readonly validCountPrefix: Int32Array;
  readonly longestRun: number;
}

/** Upper bound in watts for plausible running power samples; excludes sensor spikes. */
const MAX_PLAUSIBLE_POWER_WATTS = 3000;

/** Upper duration bound (24 hours) for the shared canonical log-spaced duration grid. */
const CANONICAL_MAX_DURATION_SECONDS = 86_400;

const isValidPowerSample = (sample: number | null): sample is number =>
  sample !== null && Number.isFinite(sample) && sample >= 0 && sample <= MAX_PLAUSIBLE_POWER_WATTS;

/**
 * Build ascending unique integer durations on a logarithmic scale
 * from 1 second up to maxDurationSeconds.
 */
export const buildLogSpacedDurations = (
  maxDurationSeconds: number,
  targetCount: number = DEFAULT_POWER_CURVE_DURATION_COUNT,
): ReadonlyArray<number> => {
  if (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds < 1) {
    return [];
  }
  const maxDuration = Math.floor(maxDurationSeconds);
  if (maxDuration === 1) {
    return [1];
  }
  const count = Number.isFinite(targetCount) && targetCount >= 2 ? Math.floor(targetCount) : 2;
  const durations: Array<number> = [];
  let previous = 0;

  for (let i = 0; i < count; i += 1) {
    const raw = Math.round(Math.pow(maxDuration, i / (count - 1)));
    const clamped = Math.min(maxDuration, Math.max(1, raw));
    if (clamped > previous) {
      durations.push(clamped);
      previous = clamped;
    }
  }

  if (previous < maxDuration) {
    durations.push(maxDuration);
  }

  return durations;
};

/**
 * The standard durations of the best efforts and the critical power history:
 * 1, 3, 5, 12, 20 and 60 minutes. The log-spaced grid does not hold them, so
 * the canonical grid adds them. Without them, a 3 minute best reads the
 * 197 second point, and a run with a longer, lower effort can win it.
 */
export const STANDARD_POWER_DURATIONS: ReadonlyArray<number> = [60, 180, 300, 720, 1200, 3600];

const normalizeDurations = (
  durationsSeconds: ReadonlyArray<number>,
  maxDuration: number,
): ReadonlyArray<number> => {
  const valid: Array<number> = [];
  for (let i = 0; i < durationsSeconds.length; i += 1) {
    const raw = durationsSeconds[i];
    if (raw !== undefined && Number.isFinite(raw)) {
      const d = Math.floor(raw);
      if (d >= 1 && d <= maxDuration) {
        valid.push(d);
      }
    }
  }
  valid.sort((a, b) => a - b);
  const unique: Array<number> = [];
  let previous = 0;
  for (let i = 0; i < valid.length; i += 1) {
    const d = valid[i];
    if (d !== undefined && d > previous) {
      unique.push(d);
      previous = d;
    }
  }
  return unique;
};

/**
 * Shared canonical duration grid so runs of different lengths align for
 * window aggregation: the log-spaced durations plus the standard durations.
 */
const CANONICAL_POWER_CURVE_DURATIONS: ReadonlyArray<number> = normalizeDurations(
  [
    ...buildLogSpacedDurations(CANONICAL_MAX_DURATION_SECONDS, DEFAULT_POWER_CURVE_DURATION_COUNT),
    ...STANDARD_POWER_DURATIONS,
  ],
  CANONICAL_MAX_DURATION_SECONDS,
);

const buildPrefixTables = (samplesWatts: ReadonlyArray<number | null>): PrefixTables => {
  const n = samplesWatts.length;
  const sumPrefix = new Float64Array(n + 1);
  const validCountPrefix = new Int32Array(n + 1);
  let longestRun = 0;
  let currentRun = 0;

  for (let i = 0; i < n; i += 1) {
    const sample = samplesWatts[i] ?? null;
    const prevSum = sumPrefix[i] ?? 0;
    const prevCount = validCountPrefix[i] ?? 0;
    if (isValidPowerSample(sample)) {
      sumPrefix[i + 1] = prevSum + sample;
      validCountPrefix[i + 1] = prevCount + 1;
      currentRun += 1;
      if (currentRun > longestRun) {
        longestRun = currentRun;
      }
    } else {
      sumPrefix[i + 1] = prevSum;
      validCountPrefix[i + 1] = prevCount;
      currentRun = 0;
    }
  }

  return { sumPrefix, validCountPrefix, longestRun };
};

const bestMeanForDuration = (
  tables: PrefixTables,
  sampleCount: number,
  duration: number,
): number | null => {
  const { sumPrefix, validCountPrefix } = tables;
  let bestSum = -1;

  for (let end: number = duration; end <= sampleCount; end += 1) {
    const start: number = end - duration;
    const validCount: number = (validCountPrefix[end] ?? 0) - (validCountPrefix[start] ?? 0);
    if (validCount === duration) {
      const windowSum: number = (sumPrefix[end] ?? 0) - (sumPrefix[start] ?? 0);
      if (windowSum > bestSum) {
        bestSum = windowSum;
      }
    }
  }

  return bestSum >= 0 ? bestSum / duration : null;
};

/**
 * Compute the best mean power in watts for each duration from 1 Hz samples.
 * Null samples mark pauses or sensor gaps; windows spanning a gap are excluded.
 */
export const computePowerCurve = (
  samplesWatts: ReadonlyArray<number | null>,
  durationsSeconds?: ReadonlyArray<number>,
): PowerCurveResult => {
  if (samplesWatts.length === 0) {
    return { modelVersion: POWER_CURVE_MODEL_VERSION, points: [] };
  }

  const tables = buildPrefixTables(samplesWatts);
  if (tables.longestRun === 0) {
    return { modelVersion: POWER_CURVE_MODEL_VERSION, points: [] };
  }

  const targetDurations =
    durationsSeconds !== undefined
      ? normalizeDurations(durationsSeconds, tables.longestRun)
      : normalizeDurations(CANONICAL_POWER_CURVE_DURATIONS, tables.longestRun);

  const points: Array<PowerCurvePoint> = [];
  for (let i = 0; i < targetDurations.length; i += 1) {
    const duration = targetDurations[i];
    if (duration === undefined) {
      continue;
    }
    const watts = bestMeanForDuration(tables, samplesWatts.length, duration);
    if (watts !== null) {
      points.push({ durationSeconds: duration, watts });
    }
  }

  return {
    modelVersion: POWER_CURVE_MODEL_VERSION,
    points,
  };
};
