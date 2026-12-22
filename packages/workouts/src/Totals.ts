/**
 * The planned time, distance and load of a workout for one runner.
 */
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import type { PlannedTotals } from "@leveret/contract/Workouts";
import { DEFAULT_LOAD_CURVE_EXPONENT } from "@leveret/models/Load";
import { flattenSteps } from "./Steps.ts";

/** The intensity of a step without a power target, as a share of critical power. */
const UNTARGETED_INTENSITY = 0.7;

/** The middle of a power target as a share of critical power. */
const intensityOf = (step: WorkoutStep, cpWatts: number): number => {
  switch (step.target.type) {
    case "percentCp":
      return (step.target.lowPct + step.target.highPct) / 200;
    case "watts":
      return (step.target.minWatts + step.target.maxWatts) / 2 / cpWatts;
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

const add = (sum: number | null, value: number | null): number | null =>
  sum === null || value === null ? null : sum + value;

/**
 * The totals of a workout. One hour at critical power has a load of 100. A
 * step counts with the middle of its target. A total is `null` when one
 * step of the workout does not tell it.
 */
export const plannedTotals = (
  workout: Workout,
  cpWatts: number | null,
  speedMps: number | null,
): PlannedTotals => {
  let seconds: number | null = 0;
  let meters: number | null = 0;
  let load: number | null = isKnown(cpWatts) ? 0 : null;
  for (const step of flattenSteps(workout.elements)) {
    const extent = stepExtent(step, speedMps);
    seconds = add(seconds, extent.seconds);
    meters = add(meters, extent.meters);
    load = add(
      load,
      extent.seconds === null || cpWatts === null
        ? null
        : (extent.seconds / 3600) * intensityOf(step, cpWatts) ** DEFAULT_LOAD_CURVE_EXPONENT * 100,
    );
  }
  return {
    seconds: seconds === null ? null : Math.round(seconds),
    distanceM: meters === null ? null : Math.round(meters),
    load: load === null ? null : Math.round(load * 10) / 10,
  };
};
