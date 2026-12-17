/**
 * Elapsed-time Best Efforts at standard running distances derived from 1 Hz
 * distance and elapsed-time streams.
 */

import { parseIsoDateToEpochDay } from "./IsoDate.ts";

/** Model version tag stored alongside computed best efforts. */
export const BEST_EFFORTS_MODEL_VERSION = "best-efforts-v1";

/** Standard distances in meters tracked for all-time and per-year Best Efforts. */
export const STANDARD_EFFORT_DISTANCES_M: ReadonlyArray<number> = [1000, 5000, 10000, 15000, 21097];

/** Maximum number of all-time records retained per standard distance. */
export const BEST_EFFORTS_ALL_TIME_LIMIT = 3;

/** Maximum number of per-year records retained per standard distance. */
export const BEST_EFFORTS_PER_YEAR_LIMIT = 5;

/** One run's 1 Hz streams used to derive elapsed-time Best Efforts. */
export interface BestEffortRunInput {
  readonly runId: string;
  readonly date: string;
  readonly elapsedSec: ReadonlyArray<number>;
  readonly distanceM: ReadonlyArray<number | null>;
  readonly powerW?: ReadonlyArray<number | null>;
  readonly heartRateBpm?: ReadonlyArray<number | null>;
}

/** A single best-effort achievement at one distance in one run. */
export interface BestEffortEntry {
  readonly distanceM: number;
  readonly runId: string;
  readonly elapsedSeconds: number;
  readonly date: string;
  readonly avgPower: number | null;
  readonly avgHr: number | null;
}

/** Ranked all-time and per-year Best Efforts for one standard distance. */
export interface DistanceBestEfforts {
  readonly distanceM: number;
  readonly allTime: ReadonlyArray<BestEffortEntry>;
  readonly byYear: Readonly<Record<string, ReadonlyArray<BestEffortEntry>>>;
}

/** Ranked Best Efforts across all standard distances. */
export interface BestEffortsReport {
  readonly modelVersion: string;
  readonly distances: ReadonlyArray<DistanceBestEfforts>;
}

interface CleanEffortSample {
  readonly elapsedSec: number;
  readonly distanceM: number;
  readonly powerW: number | null;
  readonly heartRateBpm: number | null;
}

const isValidPower = (sample: number | null | undefined): sample is number =>
  sample !== null && sample !== undefined && Number.isFinite(sample) && sample >= 0;

const isValidHr = (sample: number | null | undefined): sample is number =>
  sample !== null && sample !== undefined && Number.isFinite(sample) && sample > 0;

const isFiniteNonNegative = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value) && value >= 0;

const readOptionalNumber = (
  series: ReadonlyArray<number | null> | undefined,
  index: number,
): number | null => (series === undefined ? null : (series[index] ?? null));

const toCleanSample = (
  input: BestEffortRunInput,
  index: number,
  lastElapsed: number,
  lastDistance: number,
): CleanEffortSample | null => {
  const elapsed = input.elapsedSec[index];
  const dist = input.distanceM[index];
  if (!isFiniteNonNegative(elapsed) || !isFiniteNonNegative(dist)) {
    return null;
  }
  if (elapsed <= lastElapsed || dist < lastDistance) {
    return null;
  }
  const rawPower = readOptionalNumber(input.powerW, index);
  const rawHr = readOptionalNumber(input.heartRateBpm, index);
  return {
    elapsedSec: elapsed,
    distanceM: dist,
    powerW: isValidPower(rawPower) ? rawPower : null,
    heartRateBpm: isValidHr(rawHr) ? rawHr : null,
  };
};

const extractCleanSamples = (input: BestEffortRunInput): ReadonlyArray<CleanEffortSample> => {
  const count = Math.min(input.elapsedSec.length, input.distanceM.length);
  const samples: Array<CleanEffortSample> = [];
  let lastElapsed = -Infinity;
  let lastDistance = -Infinity;

  for (let i = 0; i < count; i += 1) {
    const sample = toCleanSample(input, i, lastElapsed, lastDistance);
    if (sample !== null) {
      samples.push(sample);
      lastElapsed = sample.elapsedSec;
      lastDistance = sample.distanceM;
    }
  }

  return samples;
};

const meanWindowMetrics = (
  samples: ReadonlyArray<CleanEffortSample>,
  start: number,
  end: number,
): { readonly avgPower: number | null; readonly avgHr: number | null } => {
  let powerSum = 0;
  let powerCount = 0;
  let hrSum = 0;
  let hrCount = 0;

  const loopEnd = end > start ? end : start + 1;
  for (let i = start; i < loopEnd; i += 1) {
    const sample = samples[i];
    if (sample === undefined) {
      continue;
    }
    if (sample.powerW !== null) {
      powerSum += sample.powerW;
      powerCount += 1;
    }
    if (sample.heartRateBpm !== null) {
      hrSum += sample.heartRateBpm;
      hrCount += 1;
    }
  }

  return {
    avgPower: powerCount > 0 ? powerSum / powerCount : null,
    avgHr: hrCount > 0 ? hrSum / hrCount : null,
  };
};

const interpolateCrossingElapsed = (
  samples: ReadonlyArray<CleanEffortSample>,
  right: number,
  targetDistance: number,
): number | null => {
  const current = samples[right];
  if (current === undefined) {
    return null;
  }
  if (right === 0 || current.distanceM === targetDistance) {
    return current.elapsedSec;
  }
  const previous = samples[right - 1];
  if (previous === undefined || previous.distanceM >= targetDistance) {
    return current.elapsedSec;
  }
  const deltaDist = current.distanceM - previous.distanceM;
  if (deltaDist <= 0) {
    return current.elapsedSec;
  }
  const fraction = (targetDistance - previous.distanceM) / deltaDist;
  return previous.elapsedSec + fraction * (current.elapsedSec - previous.elapsedSec);
};

interface BestSegmentState {
  elapsedSeconds: number;
  start: number;
  end: number;
}

const advanceLeftWindow = (
  samples: ReadonlyArray<CleanEffortSample>,
  startLeft: number,
  right: number,
  rightDistance: number,
  targetDistanceM: number,
  best: BestSegmentState,
): number => {
  let left = startLeft;
  while (left < right) {
    const leftSample = samples[left];
    if (leftSample === undefined || rightDistance - leftSample.distanceM < targetDistanceM) {
      break;
    }
    const crossing = interpolateCrossingElapsed(
      samples,
      right,
      leftSample.distanceM + targetDistanceM,
    );
    const dt = crossing === null ? Number.NaN : crossing - leftSample.elapsedSec;
    if (Number.isFinite(dt) && dt > 0 && dt < best.elapsedSeconds) {
      best.elapsedSeconds = dt;
      best.start = left;
      best.end = right;
    }
    left += 1;
  }
  return left;
};

const hasSufficientDistance = (
  samples: ReadonlyArray<CleanEffortSample>,
  targetDistanceM: number,
): boolean => {
  if (samples.length < 2 || !Number.isFinite(targetDistanceM) || targetDistanceM <= 0) {
    return false;
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  return (
    first !== undefined && last !== undefined && last.distanceM - first.distanceM >= targetDistanceM
  );
};

const findFastestSegment = (
  samples: ReadonlyArray<CleanEffortSample>,
  targetDistanceM: number,
): { readonly elapsedSeconds: number; readonly start: number; readonly end: number } | null => {
  if (!hasSufficientDistance(samples, targetDistanceM)) {
    return null;
  }

  const best: BestSegmentState = { elapsedSeconds: Infinity, start: -1, end: -1 };
  let left = 0;

  for (let right = 1; right < samples.length; right += 1) {
    const rightSample = samples[right];
    if (rightSample !== undefined) {
      left = advanceLeftWindow(samples, left, right, rightSample.distanceM, targetDistanceM, best);
    }
  }

  return Number.isFinite(best.elapsedSeconds) && best.start >= 0 ? best : null;
};

/**
 * Derive fastest elapsed-time Best Efforts for one run across the requested
 * distances (defaults to the five standard distances).
 */
export const extractRunBestEfforts = (
  input: BestEffortRunInput,
  distancesM: ReadonlyArray<number> = STANDARD_EFFORT_DISTANCES_M,
): ReadonlyArray<BestEffortEntry> => {
  if (parseIsoDateToEpochDay(input.date) === null || input.runId.length === 0) {
    return [];
  }
  const samples = extractCleanSamples(input);
  if (samples.length < 2) {
    return [];
  }

  const results: Array<BestEffortEntry> = [];
  for (let i = 0; i < distancesM.length; i += 1) {
    const distanceM = distancesM[i];
    if (distanceM === undefined || !Number.isFinite(distanceM) || distanceM <= 0) {
      continue;
    }
    const segment = findFastestSegment(samples, distanceM);
    if (segment === null) {
      continue;
    }
    const metrics = meanWindowMetrics(samples, segment.start, segment.end);
    results.push({
      distanceM,
      runId: input.runId,
      elapsedSeconds: segment.elapsedSeconds,
      date: input.date,
      avgPower: metrics.avgPower,
      avgHr: metrics.avgHr,
    });
  }

  return results;
};

const compareBestEfforts = (a: BestEffortEntry, b: BestEffortEntry): number => {
  if (a.elapsedSeconds !== b.elapsedSeconds) {
    return a.elapsedSeconds - b.elapsedSeconds;
  }
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  if (a.runId !== b.runId) {
    return a.runId < b.runId ? -1 : 1;
  }
  return 0;
};

const isValidEntry = (entry: BestEffortEntry): boolean =>
  entry.runId.length > 0 &&
  Number.isFinite(entry.distanceM) &&
  entry.distanceM > 0 &&
  Number.isFinite(entry.elapsedSeconds) &&
  entry.elapsedSeconds > 0 &&
  parseIsoDateToEpochDay(entry.date) !== null;

const groupEntriesByDistance = (
  entries: ReadonlyArray<BestEffortEntry>,
): Map<number, Array<BestEffortEntry>> => {
  const byDistance = new Map<number, Array<BestEffortEntry>>();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined || !isValidEntry(entry)) {
      continue;
    }
    const bucket = byDistance.get(entry.distanceM);
    if (bucket !== undefined) {
      bucket.push(entry);
    } else {
      byDistance.set(entry.distanceM, [entry]);
    }
  }
  return byDistance;
};

const yearOfIsoDate = (date: string): string =>
  `${date[0] ?? ""}${date[1] ?? ""}${date[2] ?? ""}${date[3] ?? ""}`;

const groupTopByYear = (
  sorted: ReadonlyArray<BestEffortEntry>,
): Readonly<Record<string, ReadonlyArray<BestEffortEntry>>> => {
  const grouped = new Map<string, Array<BestEffortEntry>>();
  for (let i = 0; i < sorted.length; i += 1) {
    const entry = sorted[i];
    if (entry === undefined) {
      continue;
    }
    const year = yearOfIsoDate(entry.date);
    const list = grouped.get(year) ?? [];
    if (list.length < BEST_EFFORTS_PER_YEAR_LIMIT) {
      list.push(entry);
      grouped.set(year, list);
    }
  }
  const byYear: Record<string, ReadonlyArray<BestEffortEntry>> = {};
  const sortedYears = Array.from(grouped.keys()).sort();
  for (let i = 0; i < sortedYears.length; i += 1) {
    const year = sortedYears[i];
    if (year !== undefined) {
      byYear[year] = grouped.get(year) ?? [];
    }
  }
  return byYear;
};

/**
 * Rank pre-computed Best Effort entries into all-time top 3 and per-year top 5
 * tables for each standard distance.
 */
export const rankBestEfforts = (
  entries: ReadonlyArray<BestEffortEntry>,
  distancesM: ReadonlyArray<number> = STANDARD_EFFORT_DISTANCES_M,
): BestEffortsReport => {
  const byDistance = groupEntriesByDistance(entries);
  const distances: Array<DistanceBestEfforts> = [];

  for (let i = 0; i < distancesM.length; i += 1) {
    const distanceM = distancesM[i];
    if (distanceM === undefined) {
      continue;
    }
    const sorted = (byDistance.get(distanceM) ?? []).slice().sort(compareBestEfforts);
    distances.push({
      distanceM,
      allTime: sorted.slice(0, BEST_EFFORTS_ALL_TIME_LIMIT),
      byYear: groupTopByYear(sorted),
    });
  }

  return {
    modelVersion: BEST_EFFORTS_MODEL_VERSION,
    distances,
  };
};

/**
 * Derive and rank Best Efforts directly from an array of 1 Hz run streams.
 */
export const computeBestEfforts = (
  runs: ReadonlyArray<BestEffortRunInput>,
  distancesM: ReadonlyArray<number> = STANDARD_EFFORT_DISTANCES_M,
): BestEffortsReport => {
  const entries: Array<BestEffortEntry> = [];
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (run === undefined) {
      continue;
    }
    const runEfforts = extractRunBestEfforts(run, distancesM);
    for (let j = 0; j < runEfforts.length; j += 1) {
      const effort = runEfforts[j];
      if (effort !== undefined) {
        entries.push(effort);
      }
    }
  }
  return rankBestEfforts(entries, distancesM);
};
