/**
 * Workout compiler: flattens repeat blocks and resolves relative targets
 * (such as percent of critical power) into a watch-ready `PreparedRun`
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import {
  PREPARED_RUN_VERSION,
  PreparedRun,
  type PreparedStep,
  type StepEnd,
  type StepKind,
  type StepTarget,
} from "@leveret/contract/PreparedRun";
import {
  MAX_WORKOUT_REPEAT_COUNT,
  type Workout,
  type WorkoutElement,
  type WorkoutStep,
  type WorkoutStepEnd,
  type WorkoutStepKind,
  type WorkoutStepTarget,
} from "@leveret/contract/Workout";
import { TARGET_LIMITS } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const ISO_TIMESTAMP_PREFIX_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T/u;

const DAYS_IN_MONTH: ReadonlyArray<number> = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const isValidCalendarDate = (date: string): boolean => {
  const match = ISO_DATE_PATTERN.exec(date);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const baseDays = DAYS_IN_MONTH[month - 1] ?? 0;
  const maxDay = month === 2 && isLeapYear(year) ? 29 : baseDays;
  return day <= maxDay;
};

const normalizeScheduledDate = (scheduledAt: string): string | null => {
  const candidate = ISO_DATE_PATTERN.test(scheduledAt)
    ? scheduledAt
    : ISO_TIMESTAMP_PREFIX_PATTERN.test(scheduledAt)
      ? Str.slice(0, 10)(scheduledAt)
      : null;
  if (candidate === null || !isValidCalendarDate(candidate)) {
    return null;
  }
  return candidate;
};

const isOrderedPositiveRange = (low: number, high: number): boolean =>
  Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > 0 && low <= high;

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

const compileStepEnd = (end: WorkoutStepEnd): Effect.Effect<StepEnd, WorkoutCompileError> => {
  switch (end.type) {
    case "seconds":
      if (!Number.isFinite(end.seconds) || end.seconds <= 0) {
        return Effect.fail(
          new WorkoutCompileError({
            code: "invalid-step-end",
            message: "Timed step duration must be finite and greater than zero.",
          }),
        );
      }
      return Effect.succeed({ type: "time", seconds: end.seconds });
    case "meters":
      if (!Number.isFinite(end.meters) || end.meters <= 0) {
        return Effect.fail(
          new WorkoutCompileError({
            code: "invalid-step-end",
            message: "Distance step length must be finite and greater than zero.",
          }),
        );
      }
      return Effect.succeed({ type: "distance", meters: end.meters });
    case "button":
      return Effect.succeed({ type: "button" });
  }
};

const ensureOrderedRange = <A>(
  low: number,
  high: number,
  message: string,
  build: () => Effect.Effect<A, WorkoutCompileError>,
): Effect.Effect<A, WorkoutCompileError> => {
  if (!isOrderedPositiveRange(low, high)) {
    return Effect.fail(
      new WorkoutCompileError({
        code: "reversed-target-bounds",
        message,
      }),
    );
  }
  return build();
};

const clampWatts = (watts: number): number =>
  Math.min(TARGET_LIMITS.watts.max, Math.max(TARGET_LIMITS.watts.min, watts));

/** A power target inside the range that a watch can use. */
const powerTarget = (minWatts: number, maxWatts: number): StepTarget => ({
  type: "power",
  minWatts: clampWatts(minWatts),
  maxWatts: clampWatts(maxWatts),
});

const compilePercentCpTarget = (
  lowPct: number,
  highPct: number,
  cpWatts: number,
): Effect.Effect<StepTarget, WorkoutCompileError> => {
  const minWatts = Math.round((cpWatts * lowPct) / 100);
  const maxWatts = Math.round((cpWatts * highPct) / 100);
  if (minWatts <= 0 || maxWatts <= 0) {
    return Effect.fail(
      new WorkoutCompileError({
        code: "non-positive-target",
        message: "Percent-CP target resolved to non-positive watts.",
      }),
    );
  }
  return Effect.succeed(powerTarget(minWatts, maxWatts));
};

const compileStepTarget = (
  target: WorkoutStepTarget,
  cpWatts: number,
): Effect.Effect<StepTarget, WorkoutCompileError> => {
  switch (target.type) {
    case "percentCp":
      return ensureOrderedRange(
        target.lowPct,
        target.highPct,
        "Percent-CP target must have positive bounds with lowPct <= highPct.",
        () => compilePercentCpTarget(target.lowPct, target.highPct, cpWatts),
      );
    case "watts":
      return ensureOrderedRange(
        target.minWatts,
        target.maxWatts,
        "Watts target must have positive bounds with minWatts <= maxWatts.",
        () => Effect.succeed(powerTarget(target.minWatts, target.maxWatts)),
      );
    case "paceSecPerKm":
      return ensureOrderedRange(
        target.minSecondsPerKm,
        target.maxSecondsPerKm,
        "Pace target must have positive bounds with minSecondsPerKm <= maxSecondsPerKm.",
        () =>
          Effect.succeed({
            type: "pace",
            minSecondsPerKilometer: target.minSecondsPerKm,
            maxSecondsPerKilometer: target.maxSecondsPerKm,
          }),
      );
    case "heartRateBpm":
      return ensureOrderedRange(
        target.minBpm,
        target.maxBpm,
        "Heart rate target must have positive bounds with minBpm <= maxBpm.",
        () =>
          Effect.succeed({
            type: "heartRate",
            minBeatsPerMinute: target.minBpm,
            maxBeatsPerMinute: target.maxBpm,
          }),
      );
    case "none":
      return Effect.succeed({ type: "none" });
  }
};

const compileSingleStep = (
  step: WorkoutStep,
  cpWatts: number,
): Effect.Effect<PreparedStep, WorkoutCompileError> =>
  Effect.gen(function* () {
    const end = yield* compileStepEnd(step.end);
    const target = yield* compileStepTarget(step.target, cpWatts);
    return {
      name: step.name,
      kind: compileStepKind(step.kind),
      end,
      target,
    };
  });

const compileElement = (
  element: WorkoutElement,
  cpWatts: number,
): Effect.Effect<ReadonlyArray<PreparedStep>, WorkoutCompileError> =>
  Effect.gen(function* () {
    if (element.type === "step") {
      return [yield* compileSingleStep(element, cpWatts)];
    }
    if (
      !Number.isInteger(element.count) ||
      element.count < 1 ||
      element.count > MAX_WORKOUT_REPEAT_COUNT
    ) {
      return yield* new WorkoutCompileError({
        code: "invalid-repeat-count",
        message: `Repeat count must be an integer between 1 and ${String(MAX_WORKOUT_REPEAT_COUNT)}.`,
      });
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
        compiled.push(yield* compileSingleStep(inner, cpWatts));
      }
    }
    return compiled;
  });

/**
 * The names of the work steps of a workout, from their own names in order. When
 * two of them share a name, each one gets its place, such as `Rep 2 / 4`. So
 * the repeats and the single steps of one workout share one count. The watch
 * shows these names, and the recording brings them to the reviews. Work steps
 * with different names keep them, such as `3 min all out` and `12 min all out`.
 * `RunPlan.stepTitle` on the watch uses the same rule for the plan of an older
 * server.
 */
export const workNames = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Arr.dedupe(names).length === names.length
    ? names
    : Arr.map(names, (_, index) => `Rep ${index + 1} / ${names.length}`);

const nameReps = (steps: ReadonlyArray<PreparedStep>): ReadonlyArray<PreparedStep> => {
  const names = workNames(Arr.flatMap(steps, ({ kind, name }) => (kind === "work" ? [name] : [])));
  let place = 0;
  return Arr.map(steps, (step) => {
    if (step.kind !== "work") {
      return step;
    }
    const name = names[place] ?? step.name;
    place += 1;
    return { ...step, name };
  });
};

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
 * Each power target stays inside `TARGET_LIMITS.watts`.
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
    if (options.runId.length === 0) {
      return yield* new WorkoutCompileError({
        code: "invalid-run-id",
        message: "runId must be a non-empty string.",
      });
    }
    const date = normalizeScheduledDate(options.scheduledAt);
    if (date === null) {
      return yield* new WorkoutCompileError({
        code: "invalid-date",
        message: "scheduledAt must be a valid YYYY-MM-DD calendar date or ISO timestamp.",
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

    return yield* Schema.decodeEffect(PreparedRun)({
      version: PREPARED_RUN_VERSION,
      id: options.runId,
      name: workout.name,
      date,
      family: workout.family,
      steps: nameReps(steps),
    }).pipe(
      Effect.mapError(
        () =>
          new WorkoutCompileError({
            code: "invalid-prepared-run",
            message: "Compiled workout did not satisfy the PreparedRun schema.",
          }),
      ),
    );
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
