/**
 * The compile step of the plan: a workout with the targets of one runner on
 * one day.
 */
import type { PreparedRun } from "@leveret/contract/PreparedRun";
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import { compileWorkout } from "@leveret/workouts/Compiler";
import type { WorkoutCompileError } from "@leveret/workouts/Errors";
import { flattenSteps } from "@leveret/workouts/Steps";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";

/** The critical power of a compile that needs none, and of the check of a saved workout. */
export const REFERENCE_CP_WATTS = 250;

/** Tells if a target of the workout is in percent of critical power. */
export const needsCp = (workout: Workout): boolean =>
  Arr.some(flattenSteps(workout.elements), (step) => step.target.type === "percentCp");

/**
 * Compiles a workout for a runner. The result is `null` when a target needs
 * a critical power and the runner has none.
 */
export const compileForRunner = (
  workout: Workout,
  options: {
    readonly cpWatts: number | null;
    readonly runId: string;
    readonly date: string;
  },
): Effect.Effect<PreparedRun | null, WorkoutCompileError> =>
  options.cpWatts === null && needsCp(workout)
    ? Effect.succeed(null)
    : compileWorkout(workout, {
        cpWatts: options.cpWatts ?? REFERENCE_CP_WATTS,
        runId: options.runId,
        scheduledAt: options.date,
      });

const withoutPercentCp = (step: WorkoutStep): WorkoutStep =>
  step.target.type === "percentCp" ? { ...step, target: { type: "none" } } : step;

/** The workout without its targets in percent of critical power. Each step keeps its end and its other targets. */
export const withoutPowerTargets = (workout: Workout): Workout => ({
  ...workout,
  elements: Arr.map(workout.elements, (element) =>
    element.type === "step"
      ? withoutPercentCp(element)
      : { ...element, steps: Arr.map(element.steps, withoutPercentCp) },
  ),
});
