/**
 * Steady-section aerobic efficiency (W/bpm) and first-half vs second-half
 * aerobic decoupling percentage. Requires at least 20 minutes of paired
 * valid 1 Hz power and heart rate samples.
 */

import { computeAerobicDecoupling } from "./Load.ts";

/** Model version tag stored alongside steady-section efficiency results. */
export const EFFICIENCY_MODEL_VERSION = "efficiency-v1";

/** Minimum paired 1 Hz sample duration (20 minutes) required for decoupling. */
export const MIN_STEADY_DURATION_SECONDS = 1200;

/** Steady-section efficiency (W/bpm) and first-half vs second-half decoupling %. */
export interface SteadyEfficiencyResult {
  readonly efficiencyWPerBpm: number;
  readonly firstHalfEfficiency: number;
  readonly secondHalfEfficiency: number;
  readonly decouplingPct: number;
  readonly pairedSeconds: number;
  readonly modelVersion: string;
}

/** A part of a run: the seconds from its start up to, but not including, its end. */
export interface SecondsRange {
  readonly startSec: number;
  readonly endSec: number;
}

/** The fewest seconds with power and heart rate that give the halves of a run: 10 minutes. */
export const MIN_HALVES_SECONDS = 600;

/** The efficiency of the two halves of a run in W/bpm, and the decoupling between them. */
export interface RunHalvesResult {
  readonly firstHalfWPerBpm: number;
  readonly secondHalfWPerBpm: number;
  readonly decouplingPct: number;
}

const isInParts = (second: number, parts: ReadonlyArray<SecondsRange>): boolean => {
  for (const { startSec, endSec } of parts) {
    if (second >= startSec && second < endSec) {
      return true;
    }
  }
  return false;
};

/**
 * The halves of the parts of a run that count, or of all its samples without
 * `parts`. The samples of the parts join before the split. `null` below
 * `MIN_HALVES_SECONDS`.
 */
export const computeRunHalves = (
  columns: {
    readonly elapsedSec: ReadonlyArray<number>;
    readonly powerW: ReadonlyArray<number | null>;
    readonly heartRateBpm: ReadonlyArray<number | null>;
  },
  parts: ReadonlyArray<SecondsRange> | null,
): RunHalvesResult | null => {
  const powerW: Array<number | null> = [];
  const heartRateBpm: Array<number | null> = [];
  for (const [index, second] of columns.elapsedSec.entries()) {
    if (parts === null || isInParts(second, parts)) {
      powerW.push(columns.powerW[index] ?? null);
      heartRateBpm.push(columns.heartRateBpm[index] ?? null);
    }
  }
  const result = computeSteadyEfficiency(powerW, heartRateBpm, MIN_HALVES_SECONDS);
  return result === null
    ? null
    : {
        firstHalfWPerBpm: result.firstHalfEfficiency,
        secondHalfWPerBpm: result.secondHalfEfficiency,
        decouplingPct: result.decouplingPct,
      };
};

/**
 * Compute W/bpm efficiency and first-half vs second-half decoupling % for a
 * steady section of at least `minDurationSeconds` (default 20 minutes).
 * Returns `null` when fewer than `minDurationSeconds` paired samples are valid.
 */
export const computeSteadyEfficiency = (
  powerWatts: ReadonlyArray<number | null>,
  heartRateBpm: ReadonlyArray<number | null>,
  minDurationSeconds: number = MIN_STEADY_DURATION_SECONDS,
): SteadyEfficiencyResult | null => {
  if (!Number.isFinite(minDurationSeconds) || minDurationSeconds < 2) {
    return null;
  }

  const result = computeAerobicDecoupling(powerWatts, heartRateBpm);
  if (
    result.pairedSeconds < minDurationSeconds ||
    result.overallEfficiency === null ||
    result.firstHalfEfficiency === null ||
    result.secondHalfEfficiency === null ||
    result.decouplingPct === null
  ) {
    return null;
  }

  return {
    efficiencyWPerBpm: result.overallEfficiency,
    firstHalfEfficiency: result.firstHalfEfficiency,
    secondHalfEfficiency: result.secondHalfEfficiency,
    decouplingPct: result.decouplingPct,
    pairedSeconds: result.pairedSeconds,
    modelVersion: EFFICIENCY_MODEL_VERSION,
  };
};

/**
 * Compute normalized W/bpm efficiency for any paired power and heart rate
 * segment (such as a Personal Stretch attempt) without a minimum duration gate.
 */
export const computeNormalizedEfficiency = (
  powerWatts: ReadonlyArray<number | null>,
  heartRateBpm: ReadonlyArray<number | null>,
): number | null => computeAerobicDecoupling(powerWatts, heartRateBpm).overallEfficiency;
