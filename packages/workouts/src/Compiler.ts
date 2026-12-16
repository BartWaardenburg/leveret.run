/**
 * Workout compiler: flattens repeat blocks and resolves relative targets
 * (such as percent of critical power) into a watch-ready `PreparedRun`
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import {
  PREPARED_RUN_VERSION,
  type PreparedRun,
  type PreparedStep,
  type StepEnd,
  type StepKind,
  type StepTarget,
} from "@leveret/contract/PreparedRun";
import type {
  Workout,
  WorkoutElement,
  WorkoutStep,
  WorkoutStepEnd,
  WorkoutStepKind,
  WorkoutStepTarget,
} from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { WorkoutCompileError } from "./Errors.ts";

/** Inputs required to compile a workout for one runner on one date. */
export interface CompileWorkoutOptions {
  readonly cpWatts: number;
  readonly runId: string;
  /** Calendar date (`YYYY-MM-DD`) or ISO 8601 timestamp starting with `YYYY-MM-DDT`. */
  readonly scheduledAt: string;
}

/** Compiled run paired with its total planned duration when every step is time-bounded. */
export interface CompiledWorkout {
  readonly run: PreparedRun;
  readonly totalPlannedSeconds: number | null;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_TIMESTAMP_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}T/u;

const normalizeScheduledDate = (scheduledAt: string): string | null => {
  if (ISO_DATE_PATTERN.test(scheduledAt)) {
    return scheduledAt;
  }
  if (ISO_TIMESTAMP_PREFIX_PATTERN.test(scheduledAt)) {
    return Str.slice(0, 10)(scheduledAt);
  }
  return null;
};

const compileStepKind = (kind: WorkoutStepKind): StepKind => {
  switch (kind) {
    case "warm-up":
      return "warmUp";
    case "work":
      return "work";
    case "recovery":
      return "recovery";
    case "cool-down":
      return "coolDown";
  }
};

const compileStepEnd = (end: WorkoutStepEnd): StepEnd => {
  switch (end.type) {
    case "seconds":
      return { type: "time", seconds: end.seconds };
    case "meters":
      return { type: "distance", meters: end.meters };
    case "button":
      return { type: "button" };
  }
};

const compileStepTarget = (
  target: WorkoutStepTarget,
  cpWatts: number,
): Effect.Effect<StepTarget, WorkoutCompileError> => {
  switch (target.type) {
    case "percentCp": {
      const minWatts = Math.round((cpWatts * target.lowPct) / 100);
      const maxWatts = Math.round((cpWatts * target.highPct) / 100);
      if (minWatts <= 0 || maxWatts <= 0) {
        return Effect.fail(
          new WorkoutCompileError({
            code: "non-positive-target",
            message: "Percent-CP target resolved to non-positive watts.",
          }),
        );
      }
      return Effect.succeed({ type: "power", minWatts, maxWatts });
    }
    case "watts":
      return Effect.succeed({
        type: "power",
        minWatts: target.minWatts,
        maxWatts: target.maxWatts,
      });
    case "paceSecPerKm":
      return Effect.succeed({
        type: "pace",
        minSecondsPerKilometer: target.minSecondsPerKm,
        maxSecondsPerKilometer: target.maxSecondsPerKm,
      });
    case "heartRateBpm":
      return Effect.succeed({
        type: "heartRate",
        minBeatsPerMinute: target.minBpm,
        maxBeatsPerMinute: target.maxBpm,
      });
    case "none":
      return Effect.succeed({ type: "none" });
  }
};

const compileSingleStep = (
  step: WorkoutStep,
  name: string,
  cpWatts: number,
): Effect.Effect<PreparedStep, WorkoutCompileError> =>
  Effect.map(compileStepTarget(step.target, cpWatts), (target) => ({
    name,
    kind: compileStepKind(step.kind),
    end: compileStepEnd(step.end),
    target,
  }));

const compileElement = (
  element: WorkoutElement,
  cpWatts: number,
): Effect.Effect<ReadonlyArray<PreparedStep>, WorkoutCompileError> =>
  Effect.gen(function* () {
    if (element.type === "step") {
      return [yield* compileSingleStep(element, element.name, cpWatts)];
    }
    if (element.steps.length === 0) {
      return yield* new WorkoutCompileError({
        code: "empty-repeat",
        message: "Repeat block must contain at least one step.",
      });
    }
    const compiled: Array<PreparedStep> = [];
    for (let rep = 1; rep <= element.count; rep += 1) {
      for (const inner of element.steps) {
        const stepName =
          element.count > 1
            ? `${inner.name} ${String(rep)} of ${String(element.count)}`
            : inner.name;
        compiled.push(yield* compileSingleStep(inner, stepName, cpWatts));
      }
    }
    return compiled;
  });

/**
 * Returns the total planned duration in seconds when every step has a fixed
 * time end condition. Returns `null` when any step ends on distance or button,
 * or when the run has no steps.
 */
export const plannedDurationSeconds = (run: PreparedRun): number | null => {
  if (run.steps.length === 0) {
    return null;
  }
  let total = 0;
  for (const step of run.steps) {
    if (step.end.type !== "time") {
      return null;
    }
    total += step.end.seconds;
  }
  return total;
};

/**
 * Compiles a versioned `Workout` into a flat `PreparedRun` for one runner and date.
 * Repeats are expanded in order and `%CP` ranges are rounded to integer watts.
 */
export const compileWorkout = (
  workout: Workout,
  options: CompileWorkoutOptions,
): Effect.Effect<PreparedRun, WorkoutCompileError> =>
  Effect.gen(function* () {
    if (!Number.isFinite(options.cpWatts) || options.cpWatts <= 0) {
      return yield* new WorkoutCompileError({
        code: "invalid-cp",
        message: "Critical power must be a finite positive number.",
      });
    }
    const date = normalizeScheduledDate(options.scheduledAt);
    if (date === null) {
      return yield* new WorkoutCompileError({
        code: "invalid-date",
        message: "scheduledAt must be a YYYY-MM-DD date or ISO timestamp.",
      });
    }
    if (workout.elements.length === 0) {
      return yield* new WorkoutCompileError({
        code: "empty-workout",
        message: "Workout must contain at least one element.",
      });
    }

    const steps: Array<PreparedStep> = [];
    for (const element of workout.elements) {
      const elementSteps = yield* compileElement(element, options.cpWatts);
      for (const compiled of elementSteps) {
        steps.push(compiled);
      }
    }

    return {
      version: PREPARED_RUN_VERSION,
      id: options.runId,
      name: workout.name,
      date,
      steps,
    };
  });

/**
 * Compiles a workout and returns both the `PreparedRun` and its total planned
 * duration when every step is time-bounded.
 */
export const compileWorkoutWithSummary = (
  workout: Workout,
  options: CompileWorkoutOptions,
): Effect.Effect<CompiledWorkout, WorkoutCompileError> =>
  Effect.map(compileWorkout(workout, options), (run) => ({
    run,
    totalPlannedSeconds: plannedDurationSeconds(run),
  }));
