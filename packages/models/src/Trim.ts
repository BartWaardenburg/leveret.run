/**
 * Pure non-destructive run sample trimming and summary recomputation.
 * Slices 1 Hz sample columns to `[startSec, endSec]` without mutating the
 * input columns and recomputes duration, distance, averages, power curve,
 * 64-point signature, steady efficiency, and load.
 */

import { computeRunLoad } from "./Load.ts";
import { computePowerCurve } from "./PowerCurve.ts";
import { computeRunSignature } from "./Signature.ts";
import { computeSteadyEfficiency } from "./efficiency.ts";

/** Model version tag for run trimming. */
export const TRIM_MODEL_VERSION = "trim-v1";

/** Minimum kept duration in seconds for a valid trim window. */
export const MIN_TRIM_DURATION_SEC = 10;

/** Inclusive trim range in seconds on the original run's elapsed timeline. */
export interface RunTrimRange {
  readonly startSec: number;
  readonly endSec: number;
}

/** 1 Hz sample columns of a recorded run. */
export interface RunTrimSampleColumns {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly powerW: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
  readonly speedMps: ReadonlyArray<number | null>;
  readonly cadenceSpm: ReadonlyArray<number | null>;
  readonly altitudeM: ReadonlyArray<number | null>;
  readonly distanceM: ReadonlyArray<number | null>;
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly formPowerW?: ReadonlyArray<number | null> | undefined;
  readonly legSpringStiffness?: ReadonlyArray<number | null> | undefined;
  readonly airPowerW?: ReadonlyArray<number | null> | undefined;
  readonly temperatureC?: ReadonlyArray<number | null> | undefined;
}

/** Validation outcome for a requested trim window. */
export type RunTrimValidationResult =
  | {
      readonly ok: true;
      readonly startSec: number;
      readonly endSec: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/** Recomputed 64-point run signature. */
export interface TrimmedRunSignature64 {
  readonly paceSecPerKm: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
}

/** Recomputed mean-maximal power entry. */
export interface TrimmedBestPower {
  readonly durationSec: number;
  readonly watts: number;
}

/** Sliced sample columns and recomputed summary metrics. */
export interface TrimmedRunMetrics {
  readonly columns: RunTrimSampleColumns;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly load: number;
  readonly signature64: TrimmedRunSignature64;
  readonly bestPowers: ReadonlyArray<TrimmedBestPower>;
  readonly decouplingPct: number | null;
  readonly efficiencyWPerBpm: number | null;
}

const round1 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 10) / 10;

const round3 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 1000) / 1000;

const roundInt = (value: number | null): number | null =>
  value === null ? null : Math.round(value);

const isFiniteNumber = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value);

const meanOf = (values: ReadonlyArray<number | null>): number | null => {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (isFiniteNumber(value)) {
      sum += value;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

const maxOf = (values: ReadonlyArray<number | null>): number | null => {
  let best: number | null = null;
  for (const value of values) {
    if (isFiniteNumber(value) && (best === null || value > best)) {
      best = value;
    }
  }
  return best;
};

const computeElevationGain = (altitudes: ReadonlyArray<number | null>): number | null => {
  let previous: number | null = null;
  let gain = 0;
  let seen = 0;
  for (const alt of altitudes) {
    if (!isFiniteNumber(alt)) {
      continue;
    }
    seen += 1;
    if (previous !== null && alt > previous) {
      gain += alt - previous;
    }
    previous = alt;
  }
  return seen > 0 ? Math.round(gain * 10) / 10 : null;
};

const findDistanceSpan = (distances: ReadonlyArray<number | null>): number | null => {
  let first: number | null = null;
  let last: number | null = null;
  for (const d of distances) {
    if (isFiniteNumber(d)) {
      if (first === null) {
        first = d;
      }
      last = d;
    }
  }
  if (first === null || last === null || last < first) {
    return null;
  }
  return Math.round((last - first) * 10) / 10;
};

const integrateSpeedDistance = (speeds: ReadonlyArray<number | null>): number => {
  let integrated = 0;
  for (const s of speeds) {
    if (isFiniteNumber(s) && s > 0) {
      integrated += s;
    }
  }
  return Math.round(integrated * 10) / 10;
};

const computeDistanceM = (
  distances: ReadonlyArray<number | null>,
  speeds: ReadonlyArray<number | null>,
): number => findDistanceSpan(distances) ?? integrateSpeedDistance(speeds);

const sampleAt = (values: ReadonlyArray<number | null>, index: number): number | null =>
  index < values.length ? (values[index] ?? null) : null;

const sliceColumn = (
  values: ReadonlyArray<number | null>,
  indices: ReadonlyArray<number>,
): ReadonlyArray<number | null> => {
  const out: Array<number | null> = [];
  for (const idx of indices) {
    out.push(sampleAt(values, idx));
  }
  return out;
};

const sliceOptionalColumn = (
  values: ReadonlyArray<number | null> | undefined,
  indices: ReadonlyArray<number>,
): ReadonlyArray<number | null> | undefined =>
  values === undefined ? undefined : sliceColumn(values, indices);

const collectSliceIndices = (
  elapsedSec: ReadonlyArray<number>,
  range: RunTrimRange,
): ReadonlyArray<number> => {
  const indices: Array<number> = [];
  for (let i = 0; i < elapsedSec.length; i += 1) {
    const t = elapsedSec[i];
    if (t !== undefined && t >= range.startSec && t <= range.endSec) {
      indices.push(i);
    }
  }
  return indices;
};

const findFirstFiniteDistance = (
  distances: ReadonlyArray<number | null>,
  indices: ReadonlyArray<number>,
): number | null => {
  for (const idx of indices) {
    const d = sampleAt(distances, idx);
    if (isFiniteNumber(d)) {
      return d;
    }
  }
  return null;
};

const rebaseElapsed = (
  elapsedSec: ReadonlyArray<number>,
  indices: ReadonlyArray<number>,
  startSec: number,
): ReadonlyArray<number> => {
  const out: Array<number> = [];
  for (const idx of indices) {
    out.push(Math.max(0, (elapsedSec[idx] ?? startSec) - startSec));
  }
  return out;
};

const rebaseDistance = (
  distances: ReadonlyArray<number | null>,
  indices: ReadonlyArray<number>,
  baseDistanceM: number | null,
): ReadonlyArray<number | null> => {
  const out: Array<number | null> = [];
  for (const idx of indices) {
    const rawDist = sampleAt(distances, idx);
    out.push(
      rawDist !== null && baseDistanceM !== null
        ? Math.round(Math.max(0, rawDist - baseDistanceM) * 10) / 10
        : rawDist,
    );
  }
  return out;
};

/**
 * Validates that `[startSec, endSec]` lies within `[0, originalDurationSec]`
 * and keeps at least `MIN_TRIM_DURATION_SEC` (10 seconds).
 */
export const validateTrimRange = (
  range: RunTrimRange,
  originalDurationSec: number,
): RunTrimValidationResult => {
  if (!Number.isFinite(originalDurationSec) || originalDurationSec < MIN_TRIM_DURATION_SEC) {
    return {
      ok: false,
      reason: `Run duration must be at least ${MIN_TRIM_DURATION_SEC} seconds to trim.`,
    };
  }
  if (!Number.isInteger(range.startSec) || !Number.isInteger(range.endSec)) {
    return { ok: false, reason: "Trim bounds must be integer seconds." };
  }
  if (range.startSec < 0) {
    return { ok: false, reason: "Trim startSec must be greater than or equal to 0." };
  }
  if (range.endSec > originalDurationSec) {
    return {
      ok: false,
      reason: `Trim endSec (${range.endSec}) cannot exceed run duration (${originalDurationSec}).`,
    };
  }
  if (range.startSec >= range.endSec) {
    return { ok: false, reason: "Trim startSec must be strictly less than endSec." };
  }
  if (range.endSec - range.startSec < MIN_TRIM_DURATION_SEC) {
    return {
      ok: false,
      reason: `Trimmed run must keep at least ${MIN_TRIM_DURATION_SEC} seconds.`,
    };
  }
  return { ok: true, startSec: range.startSec, endSec: range.endSec };
};

/**
 * Slices 1 Hz sample columns to `[range.startSec, range.endSec]` without
 * mutating the input arrays, rebasing `elapsedSec` and `distanceM` to 0.
 */
export const sliceSampleColumns = (
  columns: RunTrimSampleColumns,
  range: RunTrimRange,
): RunTrimSampleColumns => {
  const indices = collectSliceIndices(columns.elapsedSec, range);
  const baseDistanceM = findFirstFiniteDistance(columns.distanceM, indices);

  const formPowerW = sliceOptionalColumn(columns.formPowerW, indices);
  const legSpringStiffness = sliceOptionalColumn(columns.legSpringStiffness, indices);
  const airPowerW = sliceOptionalColumn(columns.airPowerW, indices);
  const temperatureC = sliceOptionalColumn(columns.temperatureC, indices);

  return {
    elapsedSec: rebaseElapsed(columns.elapsedSec, indices, range.startSec),
    powerW: sliceColumn(columns.powerW, indices),
    heartRateBpm: sliceColumn(columns.heartRateBpm, indices),
    speedMps: sliceColumn(columns.speedMps, indices),
    cadenceSpm: sliceColumn(columns.cadenceSpm, indices),
    altitudeM: sliceColumn(columns.altitudeM, indices),
    distanceM: rebaseDistance(columns.distanceM, indices, baseDistanceM),
    lat: sliceColumn(columns.lat, indices),
    lon: sliceColumn(columns.lon, indices),
    ...(formPowerW === undefined ? {} : { formPowerW }),
    ...(legSpringStiffness === undefined ? {} : { legSpringStiffness }),
    ...(airPowerW === undefined ? {} : { airPowerW }),
    ...(temperatureC === undefined ? {} : { temperatureC }),
  };
};

const deriveDurationSec = (
  elapsedSec: ReadonlyArray<number>,
  explicitDurationSec: number | undefined,
): number => {
  if (explicitDurationSec !== undefined) {
    return Math.max(0, Math.round(explicitDurationSec));
  }
  if (elapsedSec.length <= 1) {
    return elapsedSec.length;
  }
  const first = elapsedSec[0] ?? 0;
  const last = elapsedSec[elapsedSec.length - 1] ?? 0;
  return Math.max(0, Math.round(last - first));
};

const buildSignature64 = (
  speedMps: ReadonlyArray<number | null>,
  heartRateBpm: ReadonlyArray<number | null>,
): TrimmedRunSignature64 => {
  const paceSecondsPerKm: Array<number | null> = [];
  for (const speed of speedMps) {
    paceSecondsPerKm.push(isFiniteNumber(speed) && speed > 0.2 ? 1000 / speed : null);
  }
  const signature = computeRunSignature({ paceSecondsPerKm, heartRateBpm });
  const sigPace: Array<number | null> = [];
  const sigHr: Array<number | null> = [];
  for (const point of signature.points) {
    sigPace.push(round1(point.paceSecondsPerKm));
    sigHr.push(round1(point.heartRateBpm));
  }
  return { paceSecPerKm: sigPace, heartRateBpm: sigHr };
};

const buildBestPowers = (powerW: ReadonlyArray<number | null>): ReadonlyArray<TrimmedBestPower> => {
  const powerCurve = computePowerCurve(powerW);
  const bestPowers: Array<TrimmedBestPower> = [];
  for (const point of powerCurve.points) {
    bestPowers.push({
      durationSec: point.durationSeconds,
      watts: Math.round(point.watts * 10) / 10,
    });
  }
  return bestPowers;
};

const resolveTrimmedLoad = (
  powerW: ReadonlyArray<number | null>,
  durationSec: number,
  cpWatts: number | null | undefined,
  averagePowerW: number | null,
): number => {
  const effectiveCp =
    isFiniteNumber(cpWatts) && cpWatts > 0
      ? cpWatts
      : isFiniteNumber(averagePowerW) && averagePowerW > 0
        ? averagePowerW
        : null;
  if (effectiveCp !== null && powerW.length > 0) {
    const loadResult = computeRunLoad(powerW, effectiveCp);
    if (loadResult.validSeconds > 0) {
      return Math.round(loadResult.load * 10) / 10;
    }
  }
  return durationSec > 0 ? Math.round((durationSec / 60) * 10) / 10 : 0;
};

/**
 * Recomputes summary metrics, 64-point signature, power curve, steady
 * efficiency, and training load from 1 Hz sample columns.
 */
export const summarizeRunColumns = (
  columns: RunTrimSampleColumns,
  options?: {
    readonly durationSec?: number;
    readonly cpWatts?: number | null;
  },
): TrimmedRunMetrics => {
  const durationSec = deriveDurationSec(columns.elapsedSec, options?.durationSec);
  const distanceM = computeDistanceM(columns.distanceM, columns.speedMps);
  const averagePowerW = round1(meanOf(columns.powerW));
  const averageSpeedMps =
    durationSec > 0 && distanceM > 0
      ? round3(distanceM / durationSec)
      : round3(meanOf(columns.speedMps));
  const steady = computeSteadyEfficiency(columns.powerW, columns.heartRateBpm);

  return {
    columns,
    durationSec,
    distanceM,
    averagePowerW,
    maxPowerW: round1(maxOf(columns.powerW)),
    averageHeartRateBpm: round1(meanOf(columns.heartRateBpm)),
    maxHeartRateBpm: roundInt(maxOf(columns.heartRateBpm)),
    averageSpeedMps,
    averageCadenceSpm: round1(meanOf(columns.cadenceSpm)),
    elevationGainM: computeElevationGain(columns.altitudeM),
    load: resolveTrimmedLoad(columns.powerW, durationSec, options?.cpWatts, averagePowerW),
    signature64: buildSignature64(columns.speedMps, columns.heartRateBpm),
    bestPowers: buildBestPowers(columns.powerW),
    decouplingPct: steady?.decouplingPct ?? null,
    efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
  };
};

/**
 * Slices a run's 1 Hz sample columns to `[range.startSec, range.endSec]` and
 * recomputes trimmed duration, distance, averages, power curve, signature,
 * efficiency, and training load.
 */
export const trimRunSamples = (
  columns: RunTrimSampleColumns,
  range: RunTrimRange,
  cpWatts?: number | null,
): TrimmedRunMetrics => {
  const sliced = sliceSampleColumns(columns, range);
  return summarizeRunColumns(sliced, {
    durationSec: Math.max(0, Math.round(range.endSec - range.startSec)),
    cpWatts: cpWatts ?? null,
  });
};
