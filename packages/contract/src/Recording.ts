/**
 * Versioned watch recording header and upload receipt schemas
 * (docs/architecture/decisions/0006-sync-and-offline.md).
 */
import * as Schema from "effect/Schema";
import { StepKind, StepTarget } from "./PreparedRun.ts";
import { EpochMillis } from "./Time.ts";
import { WorkoutFamily } from "./Workout.ts";

/** Current version of the Leveret watch recording container format. */
export const RECORDING_FORMAT_VERSION = 1;

const Version = Schema.Literal(RECORDING_FORMAT_VERSION).check(Schema.isInt());

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

/** Source of running power samples in a watch recording. */
export const PowerSource = Schema.Literals(["pod", "watch"]).annotate({
  identifier: "PowerSource",
});

export type PowerSource = typeof PowerSource.Type;

/** One step transition recorded by the watch during a workout run. */
export const RecordingStepEvent = Schema.Struct({
  stepIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  name: Schema.NonEmptyString,
  kind: StepKind,
  /**
   * `true` for a lap of a run without a plan. The kind of a lap is `work`, so a reader that does not
   * know this key still accepts it. Absent for a step of a plan.
   */
  isLap: Schema.optionalKey(Schema.Boolean),
  startedAtSec: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  endedAtSec: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  target: StepTarget,
  plannedDurationSec: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  plannedDistanceM: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
}).annotate({ identifier: "RecordingStepEvent" });

export type RecordingStepEvent = typeof RecordingStepEvent.Type;

/** JSON header embedded at the front of a version 1 watch recording file. */
export const RecordingHeader = Schema.Struct({
  version: Version,
  runId: Schema.NonEmptyString,
  preparedRunId: Schema.NullOr(Schema.NonEmptyString),
  /** The family of the prepared run. An unstructured run has no family. */
  family: Schema.optionalKey(WorkoutFamily),
  powerSource: PowerSource,
  device: Schema.NonEmptyString,
  startedAt: EpochMillis,
  /** The IANA time zone of the watch at the start. It gives the local date of the run. */
  timeZone: Schema.optionalKey(Schema.NonEmptyString),
  sampleRateHz: Schema.Int.check(Schema.isGreaterThan(0)),
  columns: Schema.Array(Schema.NonEmptyString),
  stepEvents: Schema.Array(RecordingStepEvent),
}).annotate({ identifier: "RecordingHeader" });

export type RecordingHeader = typeof RecordingHeader.Type;

/** Maximum accepted base64-encoded watch recording payload length (16 MB). */
export const MAX_RECORDING_BASE64_LENGTH = 16 * 1024 * 1024;

/**
 * The text for a recording above a size limit. Each limit holds more than 24
 * hours of samples. The watch shows at most three short lines.
 */
export const RECORDING_TOO_LONG_TEXT =
  "A run of more than 24 hours cannot upload. It stays on your watch.";

/** Request payload for `PUT /runs/:runId/recording`. */
export const UploadRecordingRequest = Schema.Struct({
  sha256: Sha256Hex,
  recordingBase64: Schema.NonEmptyString.check(
    Schema.isMaxLength(MAX_RECORDING_BASE64_LENGTH, { message: RECORDING_TOO_LONG_TEXT }),
  ),
}).annotate({ identifier: "UploadRecordingRequest" });

export type UploadRecordingRequest = typeof UploadRecordingRequest.Type;

/** Idempotent receipt returned by `PUT /runs/:runId/recording`. */
export const UploadRecordingReceipt = Schema.Struct({
  version: Version,
  runId: Schema.NonEmptyString,
  sha256: Sha256Hex,
  deduplicated: Schema.Boolean,
}).annotate({ identifier: "UploadRecordingReceipt" });

export type UploadRecordingReceipt = typeof UploadRecordingReceipt.Type;
