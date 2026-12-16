/**
 * The prepared run: a workout that the server compiled for one runner on one
 * date, in the form that the watch runs with no connection
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 *
 * The server resolves each repeat, each percent of critical power and each
 * route distance. The watch gets a flat list of steps with absolute numbers.
 */
import * as Schema from "effect/Schema";
import { WorkoutFamily } from "./Workout.ts";

/** The version of the prepared run document. The watch rejects a version it does not know. */
export const PREPARED_RUN_VERSION = 1;

// The integer check makes the OpenAPI type `integer`, so the Swift field is an `Int`.
const Version = Schema.Literal(PREPARED_RUN_VERSION).check(Schema.isInt());

const Positive = Schema.Finite.check(Schema.isGreaterThan(0));

/** The step ends after a fixed time. */
export const TimeEnd = Schema.Struct({
  type: Schema.Literal("time"),
  seconds: Positive,
}).annotate({ identifier: "TimeEnd" });

/** The step ends after a fixed distance. */
export const DistanceEnd = Schema.Struct({
  type: Schema.Literal("distance"),
  meters: Positive,
}).annotate({ identifier: "DistanceEnd" });

/** The runner ends the step with the button. */
export const ButtonEnd = Schema.Struct({
  type: Schema.Literal("button"),
}).annotate({ identifier: "ButtonEnd" });

/** The condition that ends a step. */
export const StepEnd = Schema.Union([TimeEnd, DistanceEnd, ButtonEnd], { mode: "oneOf" }).annotate({
  identifier: "StepEnd",
});

export type StepEnd = typeof StepEnd.Type;

/** A power range in watts. */
export const PowerTarget = Schema.Struct({
  type: Schema.Literal("power"),
  minWatts: Positive,
  maxWatts: Positive,
}).annotate({ identifier: "PowerTarget" });

/** A pace range in seconds per kilometer. The fast end has the lower number. */
export const PaceTarget = Schema.Struct({
  type: Schema.Literal("pace"),
  minSecondsPerKilometer: Positive,
  maxSecondsPerKilometer: Positive,
}).annotate({ identifier: "PaceTarget" });

/** A heart rate range in beats per minute. */
export const HeartRateTarget = Schema.Struct({
  type: Schema.Literal("heartRate"),
  minBeatsPerMinute: Positive,
  maxBeatsPerMinute: Positive,
}).annotate({ identifier: "HeartRateTarget" });

/** A step without a target. */
export const NoTarget = Schema.Struct({
  type: Schema.Literal("none"),
}).annotate({ identifier: "NoTarget" });

/** The target of a step, as absolute numbers. */
export const StepTarget = Schema.Union([PowerTarget, PaceTarget, HeartRateTarget, NoTarget], {
  mode: "oneOf",
}).annotate({ identifier: "StepTarget" });

export type StepTarget = typeof StepTarget.Type;

/** The role of a step in the workout. */
export const StepKind = Schema.Literals(["warmUp", "work", "recovery", "coolDown"]).annotate({
  identifier: "StepKind",
});

export type StepKind = typeof StepKind.Type;

/** One compiled step of a prepared run. */
export const PreparedStep = Schema.Struct({
  name: Schema.NonEmptyString,
  kind: StepKind,
  end: StepEnd,
  target: StepTarget,
}).annotate({ identifier: "PreparedStep" });

export type PreparedStep = typeof PreparedStep.Type;

/** A workout compiled for one runner on one date. */
export const PreparedRun = Schema.Struct({
  version: Version,
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  /** The family of the source workout. The watch copies it into the recording header. */
  family: Schema.optionalKey(WorkoutFamily),
  steps: Schema.Array(PreparedStep),
}).annotate({ identifier: "PreparedRun" });

export type PreparedRun = typeof PreparedRun.Type;

/** The prepared runs that the watch stores for the next days. */
export const PreparedRuns = Schema.Struct({
  version: Version,
  runs: Schema.Array(PreparedRun),
}).annotate({ identifier: "PreparedRuns" });

export type PreparedRuns = typeof PreparedRuns.Type;
