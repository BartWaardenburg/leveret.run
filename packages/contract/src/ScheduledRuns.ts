/**
 * Scheduled runs: a workout and an optional route on a calendar day of the
 * runner (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * A scheduled run holds a snapshot of its workout. The snapshot is the plan
 * of that day, so the review of a run does not change with a later edit.
 */
import * as Schema from "effect/Schema";
import { PreparedStep } from "./PreparedRun.ts";
import { EpochMillis } from "./Time.ts";
import { Workout } from "./Workout.ts";
import {
  BaseRevision,
  EntityId,
  IsoDate,
  PLAN_ITEMS_VERSION,
  PlannedTotals,
  Revision,
} from "./Workouts.ts";

const Version = Schema.Literal(PLAN_ITEMS_VERSION).check(Schema.isInt());

/** The largest number of days between `from` and `to` of a list request. */
export const MAX_SCHEDULE_RANGE_DAYS = 400;

/** The largest number of operations in one batch. */
export const MAX_SCHEDULE_OPERATIONS = 200;

/** The state of a scheduled run. A run with a linked recording is `done`. */
export const ScheduledRunStatus = Schema.Literals(["planned", "skipped", "done"]).annotate({
  identifier: "ScheduledRunStatus",
});

export type ScheduledRunStatus = typeof ScheduledRunStatus.Type;

/** A workout that the runner saved. */
export const SavedWorkoutSource = Schema.Struct({
  type: Schema.Literal("saved"),
  workoutId: EntityId,
}).annotate({ identifier: "SavedWorkoutSource" });

/** A catalogue template with its values. An absent value takes the default. */
export const TemplateSource = Schema.Struct({
  type: Schema.Literal("template"),
  templateId: Schema.NonEmptyString,
  values: Schema.Record(Schema.String, Schema.Finite),
}).annotate({ identifier: "TemplateSource" });

/** Where the workout of a scheduled run comes from. The server makes the snapshot from it. */
export const WorkoutSource = Schema.Union([SavedWorkoutSource, TemplateSource], {
  mode: "oneOf",
}).annotate({ identifier: "WorkoutSource" });

export type WorkoutSource = typeof WorkoutSource.Type;

/** A scheduled run as the server stores it. */
export const StoredScheduledRun = Schema.Struct({
  id: EntityId,
  /** The calendar day of the runner. */
  date: IsoDate,
  source: WorkoutSource,
  /** The snapshot of the workout. */
  workout: Workout,
  /** The revision of the saved workout in the snapshot. `null` for a template. */
  workoutRevision: Schema.NullOr(Revision),
  routeId: Schema.NullOr(EntityId),
  status: ScheduledRunStatus,
  /** The recorded run of a `done` run. */
  runId: Schema.NullOr(Schema.NonEmptyString),
  revision: Revision,
  updatedAt: EpochMillis,
  changeSeq: Schema.Int,
}).annotate({ identifier: "StoredScheduledRun" });

export type StoredScheduledRun = typeof StoredScheduledRun.Type;

/** A scheduled run with its steps and totals for the runner of today. */
export const ScheduledRun = Schema.Struct({
  ...StoredScheduledRun.fields,
  /** The steps with absolute targets. Empty when a target needs a critical power and none is known. */
  steps: Schema.Array(PreparedStep),
  totals: PlannedTotals,
}).annotate({ identifier: "ScheduledRun" });

export type ScheduledRun = typeof ScheduledRun.Type;

/** Request payload for `PUT /scheduled-runs/:scheduledRunId`. */
export const PutScheduledRunRequest = Schema.Struct({
  date: IsoDate,
  source: WorkoutSource,
  routeId: Schema.NullOr(EntityId),
  status: Schema.Literals(["planned", "skipped"]),
  /** Links a recorded run, or unlinks it with `null`. An absent value keeps the link. */
  runId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  baseRevision: BaseRevision,
}).annotate({ identifier: "PutScheduledRunRequest" });

export type PutScheduledRunRequest = typeof PutScheduledRunRequest.Type;

/** Creates or changes one scheduled run in a batch. */
export const PutScheduledRunOperation = Schema.Struct({
  type: Schema.Literal("put"),
  id: EntityId,
  run: PutScheduledRunRequest,
}).annotate({ identifier: "PutScheduledRunOperation" });

/** Deletes one scheduled run in a batch. */
export const DeleteScheduledRunOperation = Schema.Struct({
  type: Schema.Literal("delete"),
  id: EntityId,
  baseRevision: Revision,
}).annotate({ identifier: "DeleteScheduledRunOperation" });

/** One write of a batch. */
export const ScheduledRunOperation = Schema.Union(
  [PutScheduledRunOperation, DeleteScheduledRunOperation],
  { mode: "oneOf" },
).annotate({ identifier: "ScheduledRunOperation" });

export type ScheduledRunOperation = typeof ScheduledRunOperation.Type;

/** Request payload for `POST /scheduled-runs/batch`. The server writes all operations or none. */
export const ScheduledRunBatchRequest = Schema.Struct({
  operations: Schema.Array(ScheduledRunOperation).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_SCHEDULE_OPERATIONS),
  ),
}).annotate({ identifier: "ScheduledRunBatchRequest" });

export type ScheduledRunBatchRequest = typeof ScheduledRunBatchRequest.Type;

/** The scheduled runs of a date range, by date and then by identifier. */
export const ScheduledRunListDocument = Schema.Struct({
  version: Version,
  /** The day of the request in `timeZone`. */
  today: IsoDate,
  timeZone: Schema.NonEmptyString,
  cpWatts: Schema.NullOr(Schema.Finite),
  runs: Schema.Array(ScheduledRun),
}).annotate({ identifier: "ScheduledRunListDocument" });

export type ScheduledRunListDocument = typeof ScheduledRunListDocument.Type;

/** The scheduled run after `PUT /scheduled-runs/:scheduledRunId`. */
export const ScheduledRunResponse = Schema.Struct({
  version: Version,
  run: ScheduledRun,
}).annotate({ identifier: "ScheduledRunResponse" });

export type ScheduledRunResponse = typeof ScheduledRunResponse.Type;

/** The state of each scheduled run that a batch named. */
export const ScheduledRunBatchResponse = Schema.Struct({
  version: Version,
  runs: Schema.Array(ScheduledRun),
  deletedIds: Schema.Array(EntityId),
  changeSeq: Schema.Int,
}).annotate({ identifier: "ScheduledRunBatchResponse" });

export type ScheduledRunBatchResponse = typeof ScheduledRunBatchResponse.Type;

/** Confirmation returned by `DELETE /scheduled-runs/:scheduledRunId`. */
export const DeleteScheduledRunResponse = Schema.Struct({
  version: Version,
  deletedScheduledRunId: EntityId,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteScheduledRunResponse" });

export type DeleteScheduledRunResponse = typeof DeleteScheduledRunResponse.Type;

/** The route that the runner planned for a recorded run. */
export const PlannedRoute = Schema.Struct({
  id: EntityId,
  name: Schema.NonEmptyString,
  distanceM: Schema.Finite,
  polyline: Schema.String,
}).annotate({ identifier: "PlannedRoute" });

/** The plan of a recorded run in its review. */
export const PlannedForRun = Schema.Struct({
  scheduledRunId: EntityId,
  date: IsoDate,
  workout: Workout,
  totals: PlannedTotals,
  route: Schema.NullOr(PlannedRoute),
}).annotate({ identifier: "PlannedForRun" });

export type PlannedForRun = typeof PlannedForRun.Type;
