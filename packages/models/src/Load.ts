/**
 * Run load, efficiency, and aerobic decoupling models
 * (docs/architecture/decisions/0010-models.md).
 */

/** Model version tag stored alongside computed run load and decoupling metrics. */
export const LOAD_MODEL_VERSION = "load-v1";

/** Default exponent for per-second load curve (1 hour at CP equals 100). */
export const DEFAULT_LOAD_CURVE_EXPONENT = 2;

/** Seconds in one hour, used to normalize load so 1 hour at CP equals 100. */
const SECONDS_PER_HOUR = 3600;

/** Load target for one full hour at critical power. */
const LOAD_PER_HOUR_AT_CP = 100;

/** Summary of per-second run load relative to critical power. */
export interface RunLoadResult {
  readonly load: number;
  readonly intensityRatio: number;
  readonly meanPowerWatts: number;
  readonly validSeconds: number;
  readonly modelVersion: string;
}

/** Mean power and heart rate for one half of a run. */
export interface HalfAerobicMetrics {
  readonly meanPowerWatts: number;
  readonly meanHeartRateBpm: number;
}

/** Aerobic efficiency and half-to-half decoupling for a run. */
export interface AerobicDecouplingResult {
  readonly overallEfficiency: number | null;
  readonly firstHalfEfficiency: number | null;
  readonly secondHalfEfficiency: number | null;
  readonly decouplingPct: number | null;
  readonly pairedSeconds: number;
  readonly modelVersion: string;
}

interface PairedAerobicSamples {
  readonly power: ReadonlyArray<number>;
  readonly heartRate: ReadonlyArray<number>;
}

const emptyRunLoad = (): RunLoadResult => ({
  load: 0,
  intensityRatio: 0,
  meanPowerWatts: 0,
  validSeconds: 0,
  modelVersion: LOAD_MODEL_VERSION,
});

const isValidLoadPower = (sample: number | null | undefined): sample is number =>
  sample !== null && sample !== undefined && Number.isFinite(sample) && sample >= 0;

const isValidHeartRate = (sample: number | null | undefined): sample is number =>
  sample !== null && sample !== undefined && Number.isFinite(sample) && sample > 0;

/**
 * Compute per-second run load from 1 Hz power samples and critical power in watts.
 * One hour at critical power produces a load of 100 for any positive curve exponent.
 */
export const computeRunLoad = (
  samplesWatts: ReadonlyArray<number | null>,
  cpWatts: number,
  curveExponent: number = DEFAULT_LOAD_CURVE_EXPONENT,
): RunLoadResult => {
  const validParams =
    Number.isFinite(cpWatts) &&
    cpWatts > 0 &&
    Number.isFinite(curveExponent) &&
    curveExponent > 0 &&
    samplesWatts.length > 0;
  if (!validParams) {
    return emptyRunLoad();
  }

  let powerSumWatts = 0;
  let loadSum = 0;
  let validSeconds = 0;
  const perSecondScale = LOAD_PER_HOUR_AT_CP / SECONDS_PER_HOUR;

  for (let i = 0; i < samplesWatts.length; i += 1) {
    const sample = samplesWatts[i];
    if (!isValidLoadPower(sample)) {
      continue;
    }
    validSeconds += 1;
    powerSumWatts += sample;
    loadSum += perSecondScale * Math.pow(sample / cpWatts, curveExponent);
  }

  if (validSeconds === 0) {
    return emptyRunLoad();
  }

  const meanPowerWatts = powerSumWatts / validSeconds;
  return {
    load: loadSum,
    intensityRatio: meanPowerWatts / cpWatts,
    meanPowerWatts,
    validSeconds,
    modelVersion: LOAD_MODEL_VERSION,
  };
};

/**
 * Compute aerobic efficiency in watts per beat per minute.
 * Returns null when heart rate is missing or non-positive, or power is invalid.
 */
export const computeEfficiency = (
  meanPowerWatts: number,
  meanHeartRateBpm: number,
): number | null => {
  if (
    !Number.isFinite(meanPowerWatts) ||
    !Number.isFinite(meanHeartRateBpm) ||
    meanPowerWatts < 0 ||
    meanHeartRateBpm <= 0
  ) {
    return null;
  }
  return meanPowerWatts / meanHeartRateBpm;
};

/**
 * Compute aerobic decoupling percentage between the first and second halves of a run.
 * Positive values indicate cardiac drift (lower efficiency in the second half).
 */
export const computeDecouplingFromHalves = (
  firstHalf: HalfAerobicMetrics,
  secondHalf: HalfAerobicMetrics,
): number | null => {
  const firstEfficiency = computeEfficiency(firstHalf.meanPowerWatts, firstHalf.meanHeartRateBpm);
  const secondEfficiency = computeEfficiency(
    secondHalf.meanPowerWatts,
    secondHalf.meanHeartRateBpm,
  );

  if (firstEfficiency === null || secondEfficiency === null || firstEfficiency <= 0) {
    return null;
  }

  return ((firstEfficiency - secondEfficiency) / firstEfficiency) * 100;
};

const extractPairedSamples = (
  powerWatts: ReadonlyArray<number | null>,
  heartRateBpm: ReadonlyArray<number | null>,
): PairedAerobicSamples => {
  const pairedLength = Math.min(powerWatts.length, heartRateBpm.length);
  const power: Array<number> = [];
  const heartRate: Array<number> = [];

  for (let i = 0; i < pairedLength; i += 1) {
    const p = powerWatts[i];
    const hr = heartRateBpm[i];
    if (isValidLoadPower(p) && isValidHeartRate(hr)) {
      power.push(p);
      heartRate.push(hr);
    }
  }

  return { power, heartRate };
};

const meanInRange = (values: ReadonlyArray<number>, start: number, end: number): number => {
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    sum += values[i] ?? 0;
  }
  return sum / (end - start);
};

/**
 * Compute aerobic efficiency and half-to-half decoupling from aligned 1 Hz
 * power (watts) and heart rate (bpm) samples.
 */
export const computeAerobicDecoupling = (
  powerWatts: ReadonlyArray<number | null>,
  heartRateBpm: ReadonlyArray<number | null>,
): AerobicDecouplingResult => {
  const paired = extractPairedSamples(powerWatts, heartRateBpm);
  const count = paired.power.length;
  if (count === 0) {
    return {
      overallEfficiency: null,
      firstHalfEfficiency: null,
      secondHalfEfficiency: null,
      decouplingPct: null,
      pairedSeconds: 0,
      modelVersion: LOAD_MODEL_VERSION,
    };
  }

  const overallEfficiency = computeEfficiency(
    meanInRange(paired.power, 0, count),
    meanInRange(paired.heartRate, 0, count),
  );

  if (count < 2) {
    return {
      overallEfficiency,
      firstHalfEfficiency: null,
      secondHalfEfficiency: null,
      decouplingPct: null,
      pairedSeconds: count,
      modelVersion: LOAD_MODEL_VERSION,
    };
  }

  const midpoint = Math.floor(count / 2);
  const firstHalf: HalfAerobicMetrics = {
    meanPowerWatts: meanInRange(paired.power, 0, midpoint),
    meanHeartRateBpm: meanInRange(paired.heartRate, 0, midpoint),
  };
  const secondHalf: HalfAerobicMetrics = {
    meanPowerWatts: meanInRange(paired.power, midpoint, count),
    meanHeartRateBpm: meanInRange(paired.heartRate, midpoint, count),
  };

  return {
    overallEfficiency,
    firstHalfEfficiency: computeEfficiency(firstHalf.meanPowerWatts, firstHalf.meanHeartRateBpm),
    secondHalfEfficiency: computeEfficiency(secondHalf.meanPowerWatts, secondHalf.meanHeartRateBpm),
    decouplingPct: computeDecouplingFromHalves(firstHalf, secondHalf),
    pairedSeconds: count,
    modelVersion: LOAD_MODEL_VERSION,
  };
};
