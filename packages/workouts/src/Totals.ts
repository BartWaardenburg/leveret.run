/**
 * The planned time, distance and load of a workout for one runner.
 */
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import type { PlannedTotals } from "@leveret/contract/Workouts";
import { TARGET_LIMITS } from "@leveret/contract/Workouts";
import { DEFAULT_LOAD_CURVE_EXPONENT } from "@leveret/models/Load";
import { flattenSteps } from "./Steps.ts";

/** The intensity of a step without a power target, as a share of critical power. */
const UNTARGETED_INTENSITY = 0.7;

/** The middle of a power target as a share of critical power, inside the watts that a watch can use. */
const middleOf = (low: number, high: number, cpWatts: number): number => {
  const inside = (share: number): number =>
    Math.min(TARGET_LIMITS.watts.max / cpWatts, Math.max(TARGET_LIMITS.watts.min / cpWatts, share));
  return (inside(low) + inside(high)) / 2;
};

/** The intensity of a step as a share of critical power. */
const intensityOf = (step: WorkoutStep, cpWatts: number): number => {
  switch (step.target.type) {
    case "percentCp":
      return middleOf(step.target.lowPct / 100, step.target.highPct / 100, cpWatts);
    case "watts":
      return middleOf(step.target.minWatts / cpWatts, step.target.maxWatts / cpWatts, cpWatts);
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return UNTARGETED_INTENSITY;
  }
};

const isKnown = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value > 0;

/** The time and the distance of one step. A part that nothing tells is `null`. */
const stepExtent = (
  step: WorkoutStep,
  speedMps: number | null,
): { readonly seconds: number | null; readonly meters: number | null } => {
  switch (step.end.type) {
    case "seconds":
      return {
        seconds: step.end.seconds,
        meters: isKnown(speedMps) ? step.end.seconds * speedMps : null,
      };
    case "meters":
      return {
        seconds: isKnown(speedMps) ? step.end.meters / speedMps : null,
        meters: step.end.meters,
      };
    case "button":
      return { seconds: null, meters: null };
  }
};

/** The rounded sum must stay finite, so a value near the largest number does not count. */
const isSum = (value: number | null): value is number =>
  value !== null && Number.isFinite(value * 10);

const add = (sum: number | null, value: number | null): number | null =>
  sum === null || value === null ? null : sum + value;

/**
 * The totals of a workout. One hour at critical power has a load of 100. A
 * step counts with the middle of its target. A total is absent when one
 * step of the workout does not tell it, or when the sum is not finite.
 */
export const plannedTotals = (
  workout: Workout,
  cpWatts: number | null,
  speedMps: number | null,
): PlannedTotals => {
  let seconds: number | null = 0;
  let meters: number | null = 0;
  const cp = isKnown(cpWatts) ? cpWatts : null;
  let load: number | null = cp === null ? null : 0;
  for (const step of flattenSteps(workout.elements)) {
    const extent = stepExtent(step, speedMps);
    seconds = add(seconds, extent.seconds);
    meters = add(meters, extent.meters);
    load = add(
      load,
      extent.seconds === null || cp === null
        ? null
        : (extent.seconds / 3600) * intensityOf(step, cp) ** DEFAULT_LOAD_CURVE_EXPONENT * 100,
    );
  }
  return {
    ...(isSum(seconds) ? { seconds: Math.round(seconds) } : {}),
    ...(isSum(meters) ? { distanceM: Math.round(meters) } : {}),
    ...(isSum(load) ? { load: Math.round(load * 10) / 10 } : {}),
  };
};
