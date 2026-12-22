/**
 * Structural and physiological workout validation (ADR 0011).
 *
 * Verifies non-empty structure, positive end conditions, ordered target bounds,
 * single-step W' feasibility above critical power, and cumulative W' balance
 * across repeats using Skiba exponential recovery.
 */
import {
  MAX_WORKOUT_REPEAT_COUNT,
  type Workout,
  type WorkoutElement,
  type WorkoutStep,
  type WorkoutStepTarget,
} from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import { WorkoutValidationError } from "./Errors.ts";

/** Runner physiology parameters used to validate power-based workouts. */
export interface RunnerPhysiology {
  readonly cpWatts: number;
  readonly wPrimeJoules: number;
  /** Meters per second for each watt. It gives the duration of a distance step above critical power. */
  readonly speedPerWatt?: number;
}

const isPositiveFinite = (value: number): boolean => Number.isFinite(value) && value > 0;

const checkOrderedBounds = (
  low: number,
  high: number,
  message: string,
  step: WorkoutStep,
  stepIndex: number,
): Effect.Effect<void, WorkoutValidationError> => {
  if (!isPositiveFinite(low) || !isPositiveFinite(high) || low > high) {
    return Effect.fail(
      new WorkoutValidationError({
        code: "reversed-target-bounds",
        message,
        stepIndex,
        stepName: step.name,
      }),
    );
  }
  return Effect.void;
};

const validateTargetBounds = (
  step: WorkoutStep,
  stepIndex: number,
): Effect.Effect<void, WorkoutValidationError> => {
  const { target } = step;
  switch (target.type) {
    case "percentCp":
      return checkOrderedBounds(
        target.lowPct,
        target.highPct,
        "Percent-CP target must have positive bounds with lowPct <= highPct.",
        step,
        stepIndex,
      );
    case "watts":
      return checkOrderedBounds(
        target.minWatts,
        target.maxWatts,
        "Watts target must have positive bounds with minWatts <= maxWatts.",
        step,
        stepIndex,
      );
    case "paceSecPerKm":
      return checkOrderedBounds(
        target.minSecondsPerKm,
        target.maxSecondsPerKm,
        "Pace target must have positive bounds with minSecondsPerKm <= maxSecondsPerKm.",
        step,
        stepIndex,
      );
    case "heartRateBpm":
      return checkOrderedBounds(
        target.minBpm,
        target.maxBpm,
        "Heart rate target must have positive bounds with minBpm <= maxBpm.",
        step,
        stepIndex,
      );
    case "none":
      return Effect.void;
  }
};

const validateStepEnd = (
  step: WorkoutStep,
  stepIndex: number,
): Effect.Effect<void, WorkoutValidationError> => {
  switch (step.end.type) {
    case "seconds":
      if (!isPositiveFinite(step.end.seconds)) {
        return Effect.fail(
          new WorkoutValidationError({
            code: "non-positive-duration",
            message: "Timed step duration must be finite and greater than zero.",
            stepIndex,
            stepName: step.name,
          }),
        );
      }
      return Effect.void;
    case "meters":
      if (!isPositiveFinite(step.end.meters)) {
        return Effect.fail(
          new WorkoutValidationError({
            code: "non-positive-distance",
            message: "Distance step length must be finite and greater than zero.",
            stepIndex,
            stepName: step.name,
          }),
        );
      }
      return Effect.void;
    case "button":
      return Effect.void;
  }
};

const representativePowerWatts = (target: WorkoutStepTarget, cpWatts: number): number | null => {
  switch (target.type) {
    case "percentCp":
      return (cpWatts * ((target.lowPct + target.highPct) / 2)) / 100;
    case "watts":
      return (target.minWatts + target.maxWatts) / 2;
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return null;
  }
};

/** Skiba (2012) recovery time constant in seconds for power below critical power. */
const recoveryTimeConstantSeconds = (cpWatts: number, powerWatts: number): number =>
  546 * Math.exp(-0.01 * (cpWatts - powerWatts)) + 316;

const flattenElements = (
  elements: ReadonlyArray<WorkoutElement>,
): Effect.Effect<ReadonlyArray<WorkoutStep>, WorkoutValidationError> =>
  Effect.gen(function* () {
    const flattened: Array<WorkoutStep> = [];
    for (const element of elements) {
      if (element.type === "step") {
        flattened.push(element);
        continue;
      }
      if (
        !Number.isInteger(element.count) ||
        element.count < 1 ||
        element.count > MAX_WORKOUT_REPEAT_COUNT
      ) {
        return yield* new WorkoutValidationError({
          code: "invalid-repeat-count",
          message: `Repeat count must be an integer between 1 and ${String(MAX_WORKOUT_REPEAT_COUNT)}.`,
        });
      }
      if (element.steps.length === 0) {
        return yield* new WorkoutValidationError({
          code: "empty-repeat",
          message: "Repeat block must contain at least one step.",
        });
      }
      for (let rep = 0; rep < element.count; rep += 1) {
        for (const inner of element.steps) {
          flattened.push(inner);
        }
      }
    }
    return flattened;
  });

/** The duration of a step with a power target, or `null` when nothing tells it. */
const durationOf = (
  { end }: WorkoutStep,
  targetWatts: number,
  { speedPerWatt }: RunnerPhysiology,
): number | null => {
  if (end.type === "seconds") {
    return end.seconds;
  }
  return end.type === "meters" && speedPerWatt !== undefined && isPositiveFinite(speedPerWatt)
    ? end.meters / (speedPerWatt * targetWatts)
    : null;
};

const advanceWPrimeBalance = (
  step: WorkoutStep,
  stepIndex: number,
  physiology: RunnerPhysiology,
  wPrimeBalance: number,
): Effect.Effect<number, WorkoutValidationError> => {
  const targetWatts = representativePowerWatts(step.target, physiology.cpWatts);
  if (targetWatts === null) {
    return Effect.succeed(wPrimeBalance);
  }

  const durationSec = durationOf(step, targetWatts, physiology);
  if (durationSec === null) {
    if (targetWatts > physiology.cpWatts) {
      return Effect.fail(
        new WorkoutValidationError({
          code: "above-cp-requires-duration",
          message:
            "A step above critical power needs a duration, or a distance and the speed of the runner, to verify W' feasibility.",
          stepIndex,
          stepName: step.name,
        }),
      );
    }
    return Effect.succeed(wPrimeBalance);
  }

  if (targetWatts > physiology.cpWatts) {
    const excessWatts = targetWatts - physiology.cpWatts;
    if (durationSec >= physiology.wPrimeJoules / excessWatts) {
      return Effect.fail(
        new WorkoutValidationError({
          code: "step-exceeds-w-prime",
          message: "Step duration exceeds single-step W' capacity above critical power.",
          stepIndex,
          stepName: step.name,
        }),
      );
    }
    const nextBalance = wPrimeBalance - excessWatts * durationSec;
    if (nextBalance <= 0) {
      return Effect.fail(
        new WorkoutValidationError({
          code: "w-prime-depleted",
          message: "Cumulative W' balance reaches zero or below during this step.",
          stepIndex,
          stepName: step.name,
        }),
      );
    }
    return Effect.succeed(nextBalance);
  }

  if (targetWatts < physiology.cpWatts && wPrimeBalance < physiology.wPrimeJoules) {
    const tau = recoveryTimeConstantSeconds(physiology.cpWatts, targetWatts);
    const deficit = physiology.wPrimeJoules - wPrimeBalance;
    return Effect.succeed(physiology.wPrimeJoules - deficit * Math.exp(-durationSec / tau));
  }

  return Effect.succeed(wPrimeBalance);
};

/**
 * Validates a workout against structural rules and the runner's critical power
 * and W' capacity (ADR 0011).
 */
export const validateWorkout = (
  workout: Workout,
  physiology: RunnerPhysiology,
): Effect.Effect<void, WorkoutValidationError> =>
  Effect.gen(function* () {
    if (!isPositiveFinite(physiology.cpWatts) || !isPositiveFinite(physiology.wPrimeJoules)) {
      return yield* new WorkoutValidationError({
        code: "invalid-physiology",
        message: "Critical power and W' must be finite positive numbers.",
      });
    }
    if (workout.elements.length === 0) {
      return yield* new WorkoutValidationError({
        code: "empty-workout",
        message: "Workout must contain at least one step or repeat.",
      });
    }

    const flattened = yield* flattenElements(workout.elements);
    let wPrimeBalance = physiology.wPrimeJoules;

    for (let stepIndex = 0; stepIndex < flattened.length; stepIndex += 1) {
      const step = flattened[stepIndex];
      if (step === undefined) {
        continue;
      }
      yield* validateStepEnd(step, stepIndex);
      yield* validateTargetBounds(step, stepIndex);
      wPrimeBalance = yield* advanceWPrimeBalance(step, stepIndex, physiology, wPrimeBalance);
    }
  });
