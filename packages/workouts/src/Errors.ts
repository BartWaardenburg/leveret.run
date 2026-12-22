/**
 * Typed domain errors for workout validation and compilation.
 */
import * as Schema from "effect/Schema";

/** Machine-readable reason why a workout failed validation. */
export const WorkoutValidationErrorCode = Schema.Literals([
  "empty-workout",
  "empty-repeat",
  "invalid-repeat-count",
  "non-positive-duration",
  "non-positive-distance",
  "reversed-target-bounds",
  "invalid-physiology",
  "above-cp-requires-duration",
  "step-exceeds-w-prime",
  "w-prime-depleted",
]);

export type WorkoutValidationErrorCode = typeof WorkoutValidationErrorCode.Type;

/** Raised when a workout fails structural or physiological validation (ADR 0011). */
export class WorkoutValidationError extends Schema.TaggedError<WorkoutValidationError>()(
  "@leveret/workouts/WorkoutValidationError",
  {
    code: WorkoutValidationErrorCode,
    message: Schema.String,
    stepIndex: Schema.optional(Schema.Int),
    stepName: Schema.optional(Schema.String),
  },
) {}

/** Machine-readable reason why a workout failed compilation. */
export const WorkoutCompileErrorCode = Schema.Literals([
  "invalid-cp",
  "invalid-date",
  "invalid-run-id",
  "empty-workout",
  "empty-repeat",
  "invalid-repeat-count",
  "invalid-step-end",
  "reversed-target-bounds",
  "non-positive-target",
  "invalid-prepared-run",
]);

export type WorkoutCompileErrorCode = typeof WorkoutCompileErrorCode.Type;

/** Raised when compiling a workout into a `PreparedRun` fails. */
export class WorkoutCompileError extends Schema.TaggedError<WorkoutCompileError>()(
  "@leveret/workouts/WorkoutCompileError",
  {
    code: WorkoutCompileErrorCode,
    message: Schema.String,
  },
) {}

/** Machine-readable reason why a catalogue template refused its values. */
export const TemplateErrorCode = Schema.Literals([
  "unknown-template",
  "unknown-param",
  "out-of-range",
  "off-step",
]);

export type TemplateErrorCode = typeof TemplateErrorCode.Type;

/** Raised when a template does not exist or refuses a parameter value. */
export class TemplateError extends Schema.TaggedError<TemplateError>()(
  "@leveret/workouts/TemplateError",
  {
    code: TemplateErrorCode,
    message: Schema.String,
  },
) {}
