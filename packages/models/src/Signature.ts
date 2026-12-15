/**
 * Fixed 64-point run signature downsampled from 1 Hz pace (seconds per km)
 * and heart rate (beats per minute) channels (DESIGN.md).
 */

/** Model version tag stored alongside computed run signatures. */
export const SIGNATURE_MODEL_VERSION = "signature-v1";

/** Fixed number of bars in a run signature. */
export const SIGNATURE_POINT_COUNT = 64;

/** Raw 1 Hz pace and heart rate inputs for a run signature. */
export interface RunSignatureInput {
  readonly paceSecondsPerKm: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
}

/** One bar of a run signature: pace above the baseline, heart rate below. */
export interface RunSignaturePoint {
  readonly index: number;
  readonly paceSecondsPerKm: number | null;
  readonly heartRateBpm: number | null;
}

/** Fixed-length downsampled signature of a run. */
export interface RunSignature {
  readonly modelVersion: string;
  readonly pointCount: number;
  readonly points: ReadonlyArray<RunSignaturePoint>;
}

const sanitizePositive = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
};

const meanPositiveInRange = (
  samples: ReadonlyArray<number | null>,
  start: number,
  end: number,
): number | null => {
  let sum = 0;
  let count = 0;
  const limit = Math.min(end, samples.length);
  for (let i = start; i < limit; i += 1) {
    const valid = sanitizePositive(samples[i]);
    if (valid !== null) {
      sum += valid;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

/**
 * Downsample 1 Hz pace (sec/km) and heart rate (bpm) arrays into a fixed
 * 64-point run signature, preserving sensor gaps as null without producing NaN.
 */
export const computeRunSignature = (input: RunSignatureInput): RunSignature => {
  const { paceSecondsPerKm, heartRateBpm } = input;
  const totalLength = Math.max(paceSecondsPerKm.length, heartRateBpm.length);
  const points: Array<RunSignaturePoint> = [];

  if (totalLength === 0) {
    for (let i = 0; i < SIGNATURE_POINT_COUNT; i += 1) {
      points.push({
        index: i,
        paceSecondsPerKm: null,
        heartRateBpm: null,
      });
    }
    return {
      modelVersion: SIGNATURE_MODEL_VERSION,
      pointCount: SIGNATURE_POINT_COUNT,
      points,
    };
  }

  for (let i = 0; i < SIGNATURE_POINT_COUNT; i += 1) {
    if (totalLength >= SIGNATURE_POINT_COUNT) {
      const start = Math.floor((i * totalLength) / SIGNATURE_POINT_COUNT);
      const end = Math.floor(((i + 1) * totalLength) / SIGNATURE_POINT_COUNT);
      points.push({
        index: i,
        paceSecondsPerKm: meanPositiveInRange(paceSecondsPerKm, start, end),
        heartRateBpm: meanPositiveInRange(heartRateBpm, start, end),
      });
    } else {
      const sourceIndex = Math.min(
        totalLength - 1,
        Math.floor((i * totalLength) / SIGNATURE_POINT_COUNT),
      );
      points.push({
        index: i,
        paceSecondsPerKm: sanitizePositive(paceSecondsPerKm[sourceIndex]),
        heartRateBpm: sanitizePositive(heartRateBpm[sourceIndex]),
      });
    }
  }

  return {
    modelVersion: SIGNATURE_MODEL_VERSION,
    pointCount: SIGNATURE_POINT_COUNT,
    points,
  };
};
