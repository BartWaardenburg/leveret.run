/**
 * Versioned workout document schema (ADR 0011).
 *
 * A workout holds relative targets (such as percent of critical power) and
 * repeat blocks. The server compiles a workout into a flat `PreparedRun` with
 * absolute targets for one runner on one date.
 */
import * as Schema from "effect/Schema";

/** The version of the workout document. */
export const WORKOUT_VERSION = 1;

const Version = Schema.Literal(WORKOUT_VERSION).check(Schema.isInt());

const Positive = Schema.Finite.check(Schema.isGreaterThan(0));

/** Maximum number of repetitions allowed in a single repeat block. */
export const MAX_WORKOUT_REPEAT_COUNT = 100;

const RepeatCount = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(MAX_WORKOUT_REPEAT_COUNT),
);

/** Training family of a workout. */
export const WorkoutFamily = Schema.Literals([
  "easy",
  "reps",
  "long",
  "steady_hard",
  "test",
]).annotate({ identifier: "WorkoutFamily" });

export type WorkoutFamily = typeof WorkoutFamily.Type;

/** Role of a step in a workout. */
export const WorkoutStepKind = Schema.Literals([
  "warm-up",
  "work",
  "recovery",
  "cool-down",
]).annotate({ identifier: "WorkoutStepKind" });

export type WorkoutStepKind = typeof WorkoutStepKind.Type;

/** The step ends after a fixed duration in seconds. */
export const WorkoutSecondsEnd = Schema.Struct({
  type: Schema.Literal("seconds"),
  seconds: Positive,
}).annotate({ identifier: "WorkoutSecondsEnd" });

/** The step ends after a fixed distance in meters. */
export const WorkoutMetersEnd = Schema.Struct({
  type: Schema.Literal("meters"),
  meters: Positive,
}).annotate({ identifier: "WorkoutMetersEnd" });

/** The runner ends the step manually with the button. */
export const WorkoutButtonEnd = Schema.Struct({
  type: Schema.Literal("button"),
}).annotate({ identifier: "WorkoutButtonEnd" });

/** End condition of a workout step. */
export const WorkoutStepEnd = Schema.Union(
  [WorkoutSecondsEnd, WorkoutMetersEnd, WorkoutButtonEnd],
  { mode: "oneOf" },
).annotate({ identifier: "WorkoutStepEnd" });

export type WorkoutStepEnd = typeof WorkoutStepEnd.Type;

/** Target range expressed as percentages of critical power. */
export const PercentCpTarget = Schema.Struct({
  type: Schema.Literal("percentCp"),
  lowPct: Positive,
  highPct: Positive,
}).annotate({ identifier: "PercentCpTarget" });

/** Target range expressed in absolute watts. */
export const WattsTarget = Schema.Struct({
  type: Schema.Literal("watts"),
  minWatts: Positive,
  maxWatts: Positive,
}).annotate({ identifier: "WattsTarget" });

/** Target range expressed in seconds per kilometer. */
export const PaceSecPerKmTarget = Schema.Struct({
  type: Schema.Literal("paceSecPerKm"),
  minSecondsPerKm: Positive,
  maxSecondsPerKm: Positive,
}).annotate({ identifier: "PaceSecPerKmTarget" });

/** Target range expressed in heart rate beats per minute. */
export const HeartRateBpmTarget = Schema.Struct({
  type: Schema.Literal("heartRateBpm"),
  minBpm: Positive,
  maxBpm: Positive,
}).annotate({ identifier: "HeartRateBpmTarget" });

/** Step without an intensity target. */
export const WorkoutNoTarget = Schema.Struct({
  type: Schema.Literal("none"),
}).annotate({ identifier: "WorkoutNoTarget" });

/** Intensity target of a workout step. */
export const WorkoutStepTarget = Schema.Union(
  [PercentCpTarget, WattsTarget, PaceSecPerKmTarget, HeartRateBpmTarget, WorkoutNoTarget],
  { mode: "oneOf" },
).annotate({ identifier: "WorkoutStepTarget" });

export type WorkoutStepTarget = typeof WorkoutStepTarget.Type;

/** Single step in a workout definition. */
export const WorkoutStep = Schema.Struct({
  type: Schema.Literal("step"),
  kind: WorkoutStepKind,
  name: Schema.NonEmptyString,
  end: WorkoutStepEnd,
  target: WorkoutStepTarget,
}).annotate({ identifier: "WorkoutStep" });

export type WorkoutStep = typeof WorkoutStep.Type;

/** Repeated block of steps in a workout definition. */
export const WorkoutRepeat = Schema.Struct({
  type: Schema.Literal("repeat"),
  count: RepeatCount,
  steps: Schema.Array(WorkoutStep),
}).annotate({ identifier: "WorkoutRepeat" });

export type WorkoutRepeat = typeof WorkoutRepeat.Type;

/** Top-level element of a workout: either a single step or a repeat block. */
export const WorkoutElement = Schema.Union([WorkoutStep, WorkoutRepeat], {
  mode: "oneOf",
}).annotate({ identifier: "WorkoutElement" });

export type WorkoutElement = typeof WorkoutElement.Type;

/** Versioned workout definition with relative targets and repeat blocks. */
export const Workout = Schema.Struct({
  version: Version,
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  family: WorkoutFamily,
  elements: Schema.Array(WorkoutElement),
}).annotate({ identifier: "Workout" });

export type Workout = typeof Workout.Type;
