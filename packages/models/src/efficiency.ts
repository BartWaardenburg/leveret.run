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
