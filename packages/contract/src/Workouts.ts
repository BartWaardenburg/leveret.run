/**
 * Saved workouts and the workout catalogue, and the parts that the plan
 * documents share: identifiers, dates, revisions and planned totals
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * An absent value is an absent key and never `null`: the Swift generator
 * skips a property with a `null` type, so the phone would never see it.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { PreparedStep } from "./PreparedRun.ts";
import { EpochMillis } from "./Time.ts";
import { Workout, WorkoutFamily } from "./Workout.ts";

/** Version of the saved workout, catalogue and scheduled run documents. */
export const PLAN_ITEMS_VERSION = 1;

const Version = Schema.Literal(PLAN_ITEMS_VERSION).check(Schema.isInt());

/** An identifier that a client makes for an item, such as a workout, a scheduled run or a route. */
export const EntityId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._~=,-]{0,95}$/u),
);

/** A calendar day, `YYYY-MM-DD`. */
export const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

/** The revision of a stored document. A write that changes the document adds one. */
export const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** The revision that a write starts from. An absent value creates. A number must equal the stored revision. */
export const BaseRevision = Schema.optionalKey(Revision);

/** The largest number of characters in the name of a saved workout. */
export const MAX_WORKOUT_NAME_LENGTH = 80;

/** The largest number of elements in a saved workout. */
export const MAX_WORKOUT_ELEMENTS = 50;

/** The largest number of steps in a saved workout after the repeats. */
export const MAX_WORKOUT_STEPS = 200;

/** The largest JSON text of a saved workout, in bytes. */
export const MAX_WORKOUT_BYTES = 32 * 1024;

/** The largest number of saved workouts of one runner, without the deleted ones. */
export const MAX_SAVED_WORKOUTS = 500;

/** The longest timed step of a workout: 24 hours. */
export const MAX_STEP_SECONDS = 24 * 60 * 60;

/** The longest distance step of a workout: 500 km. */
export const MAX_STEP_METERS = 500_000;

/** The largest sum of the timed steps of a workout after the repeats: 48 hours. */
export const MAX_WORKOUT_SECONDS = 48 * 60 * 60;

/** The largest sum of the distance steps of a workout after the repeats: 1 000 km. */
export const MAX_WORKOUT_METERS = 1_000_000;

/** The lowest and the highest value of each kind of target. */
export const TARGET_LIMITS = {
  percentCp: { min: 10, max: 500 },
  watts: { min: 10, max: 3000 },
  paceSecPerKm: { min: 60, max: 3600 },
  heartRateBpm: { min: 30, max: 250 },
} as const;

/** What a catalogue template trains. */
export const TemplatePurpose = Schema.Literals([
  "recovery",
  "endurance",
  "tempo",
  "threshold",
  "vo2",
  "test",
]).annotate({ identifier: "TemplatePurpose" });

export type TemplatePurpose = typeof TemplatePurpose.Type;

/** One numeric parameter of a catalogue template. */
export const TemplateParam = Schema.Struct({
  key: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  unit: Schema.Literals(["count", "min", "s", "km", "m", "pctCp"]),
  min: Schema.Finite,
  max: Schema.Finite,
  step: Schema.Finite,
  default: Schema.Finite,
}).annotate({ identifier: "TemplateParam" });

export type TemplateParam = typeof TemplateParam.Type;

/** The planned time, distance and load of a workout for one runner. */
export const PlannedTotals = Schema.Struct({
  /** Absent with a step until the button, or with a distance step and no speed of the runner. */
  seconds: Schema.optionalKey(Schema.Finite),
  /** Absent with a step until the button, or with a timed step and no speed of the runner. */
  distanceM: Schema.optionalKey(Schema.Finite),
  /** Absent without a critical power, or without `seconds`. */
  load: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "PlannedTotals" });

export type PlannedTotals = typeof PlannedTotals.Type;

/** A workout that the runner saved. */
export const SavedWorkout = Schema.Struct({
  id: EntityId,
  /** The document. `workout.id` equals `id`. */
  workout: Workout,
  /** The catalogue template that the runner started from. */
  templateId: Schema.optionalKey(Schema.String),
  /** The server keeps `workout.name` equal to the name of the structure. */
  autoName: Schema.Boolean,
  revision: Revision,
  updatedAt: EpochMillis,
  deleted: Schema.Boolean,
  changeSeq: Schema.Int,
}).annotate({ identifier: "SavedWorkout" });

export type SavedWorkout = typeof SavedWorkout.Type;

/** Request payload for `PUT /workouts/:workoutId`. */
export const PutWorkoutRequest = Schema.Struct({
  workout: Workout,
  /** The catalogue template that the runner started from. An absent value keeps the stored one. */
  templateId: Schema.optionalKey(Schema.String),
  autoName: Schema.Boolean,
  baseRevision: BaseRevision,
}).annotate({ identifier: "PutWorkoutRequest" });

export type PutWorkoutRequest = typeof PutWorkoutRequest.Type;

/** The saved workout after `PUT /workouts/:workoutId`. */
export const WorkoutResponse = Schema.Struct({
  version: Version,
  workout: SavedWorkout,
  /** The scheduled runs that got the new workout with this write. */
  updatedScheduledRunIds: Schema.Array(EntityId),
}).annotate({ identifier: "WorkoutResponse" });

export type WorkoutResponse = typeof WorkoutResponse.Type;

/** The saved workouts returned by `GET /workouts`, without the deleted ones. */
export const WorkoutListDocument = Schema.Struct({
  version: Version,
  workouts: Schema.Array(SavedWorkout),
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "WorkoutListDocument" });

export type WorkoutListDocument = typeof WorkoutListDocument.Type;

/** Confirmation returned by `DELETE /workouts/:workoutId`. */
export const DeleteWorkoutResponse = Schema.Struct({
  version: Version,
  deletedWorkoutId: EntityId,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteWorkoutResponse" });

export type DeleteWorkoutResponse = typeof DeleteWorkoutResponse.Type;

/** One template of the catalogue with its default workout, compiled for the runner. */
export const CatalogueTemplate = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  family: WorkoutFamily,
  purpose: TemplatePurpose,
  params: Schema.Array(TemplateParam),
  defaultWorkout: Workout,
  defaultTotals: PlannedTotals,
  /** The steps with absolute targets. Empty without a critical power. */
  defaultSteps: Schema.Array(PreparedStep),
}).annotate({ identifier: "CatalogueTemplate" });

export type CatalogueTemplate = typeof CatalogueTemplate.Type;

/** The answer of `GET /workouts/catalogue`. */
export const WorkoutCatalogueDocument = Schema.Struct({
  version: Version,
  /** The critical power of the targets. Absent when the runner has none. */
  cpWatts: Schema.optionalKey(Schema.Finite),
  templates: Schema.Array(CatalogueTemplate),
}).annotate({ identifier: "WorkoutCatalogueDocument" });

export type WorkoutCatalogueDocument = typeof WorkoutCatalogueDocument.Type;
