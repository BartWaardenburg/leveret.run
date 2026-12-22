/**
 * The limits of the steps, the time, the distance and the targets of a workout
 * that a runner saves. The sums of a workout inside them are always finite.
 */
import type { Workout, WorkoutStep, WorkoutStepTarget } from "@leveret/contract/Workout";
import {
  MAX_STEP_METERS,
  MAX_STEP_SECONDS,
  MAX_WORKOUT_METERS,
  MAX_WORKOUT_SECONDS,
  MAX_WORKOUT_STEPS,
  TARGET_LIMITS,
} from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import { countSteps, flattenSteps } from "./Steps.ts";

const SECONDS_PER_HOUR = 3600;
const METERS_PER_KM = 1000;

/** The lowest and the highest value of a target, and the name of its unit. */
const boundsOf = (
  target: Exclude<WorkoutStepTarget, { readonly type: "none" }>,
): { readonly low: number; readonly high: number; readonly name: string } => {
  switch (target.type) {
    case "percentCp":
      return { low: target.lowPct, high: target.highPct, name: "percent of critical power" };
    case "watts":
      return { low: target.minWatts, high: target.maxWatts, name: "watts" };
    case "paceSecPerKm":
      return {
        low: target.minSecondsPerKm,
        high: target.maxSecondsPerKm,
        name: "seconds per kilometer",
      };
    case "heartRateBpm":
      return { low: target.minBpm, high: target.maxBpm, name: "beats per minute" };
  }
};

const targetProblem = (step: WorkoutStep): string | null => {
  if (step.target.type === "none") {
    return null;
  }
  const { high, low, name } = boundsOf(step.target);
  const { max, min } = TARGET_LIMITS[step.target.type];
  return low >= min && high <= max
    ? null
    : `The target of step ${step.name} must be from ${min} to ${max} ${name}.`;
};

const secondsOf = (step: WorkoutStep): number =>
  step.end.type === "seconds" ? step.end.seconds : 0;

const metersOf = (step: WorkoutStep): number => (step.end.type === "meters" ? step.end.meters : 0);

const stepProblem = (step: WorkoutStep): string | null => {
  if (secondsOf(step) > MAX_STEP_SECONDS) {
    return `Step ${step.name} is longer than ${MAX_STEP_SECONDS / SECONDS_PER_HOUR} hours.`;
  }
  return metersOf(step) > MAX_STEP_METERS
    ? `Step ${step.name} is longer than ${MAX_STEP_METERS / METERS_PER_KM} km.`
    : targetProblem(step);
};

/** The first limit of steps, time, distance or target that a workout breaks, or `null`. */
export const extentProblem = (workout: Workout): string | null => {
  if (countSteps(workout.elements) > MAX_WORKOUT_STEPS) {
    return `A workout has at most ${MAX_WORKOUT_STEPS} steps after the repeats.`;
  }
  const steps = flattenSteps(workout.elements);
  for (const step of steps) {
    const problem = stepProblem(step);
    if (problem !== null) {
      return problem;
    }
  }
  if (Arr.reduce(steps, 0, (sum, step) => sum + secondsOf(step)) > MAX_WORKOUT_SECONDS) {
    return `A workout has at most ${MAX_WORKOUT_SECONDS / SECONDS_PER_HOUR} hours of timed steps.`;
  }
  return Arr.reduce(steps, 0, (sum, step) => sum + metersOf(step)) > MAX_WORKOUT_METERS
    ? `A workout has at most ${MAX_WORKOUT_METERS / METERS_PER_KM} km of distance steps.`
    : null;
};
