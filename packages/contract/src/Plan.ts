/**
 * Server-side training plan persistence schemas shared across the API Worker,
 * web app, and Swift clients.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EpochMillis } from "./Time.ts";
import { Revision } from "./Workouts.ts";

/** Version of the training plan document. */
export const PLAN_DOCUMENT_VERSION = 1;

const Version = Schema.Literal(PLAN_DOCUMENT_VERSION).check(Schema.isInt());
const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

/** Training block phase for one week of a training plan. */
export const PlanPhase = Schema.Literals(["base", "build", "peak", "taper", "race"]).annotate({
  identifier: "PlanPhase",
});

export type PlanPhase = typeof PlanPhase.Type;

/** Supported adaptation types that modify a training plan schedule. */
export const PlanAdaptationKind = Schema.Literals([
  "vacation",
  "illness",
  "missed_week",
  "b_race",
]).annotate({ identifier: "PlanAdaptationKind" });

export type PlanAdaptationKind = typeof PlanAdaptationKind.Type;

/** Target goal race for a training plan. */
export const GoalRace = Schema.Struct({
  name: Schema.NonEmptyString,
  date: IsoDate,
  distanceKm: Schema.Finite.check(Schema.isGreaterThan(0)),
  targetMinSec: Schema.Int.check(Schema.isGreaterThan(0)),
  targetMaxSec: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "GoalRace" });

export type GoalRace = typeof GoalRace.Type;

/** One week in the training block schedule. */
export const PlanBlockWeek = Schema.Struct({
  weekNumber: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(52)),
  startDate: IsoDate,
  phase: PlanPhase,
  loadBudget: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  longRunKm: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  isDeload: Schema.Boolean,
  isBRace: Schema.Boolean,
}).annotate({ identifier: "PlanBlockWeek" });

export type PlanBlockWeek = typeof PlanBlockWeek.Type;

/** One applied adaptation (vacation, illness, missed week, or B-race). */
export const PlanAdaptation = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: PlanAdaptationKind,
  startDate: IsoDate,
  endDate: IsoDate,
  capacityPct: Schema.Finite.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(100),
  ),
  note: Schema.optional(Schema.String),
}).annotate({ identifier: "PlanAdaptation" });

export type PlanAdaptation = typeof PlanAdaptation.Type;

/** The last time that the server made the weeks and the runs of the plan. */
export const PlanGeneration = Schema.Struct({
  generatedAt: EpochMillis,
  rulesVersion: Schema.NonEmptyString,
  /** The number of the generation, from 1. */
  revision: Revision,
  /**
   * The goal race, an adaptation or the rules changed, or the done load of a
   * week left its budget. A new generation then fits better.
   */
  stale: Schema.Boolean,
}).annotate({ identifier: "PlanGeneration" });

export type PlanGeneration = typeof PlanGeneration.Type;

/** Persisted per-user training plan. */
export const TrainingPlan = Schema.Struct({
  goalRace: Schema.NullOr(GoalRace),
  blockWeeks: Schema.Array(PlanBlockWeek),
  adaptations: Schema.Array(PlanAdaptation),
  updatedAt: EpochMillis,
  changeSeq: Schema.Int,
  /** The server always sends it. A write that changes the plan adds one. */
  revision: Schema.optionalKey(Revision),
  /** Absent for a plan that no generation made. */
  generation: Schema.optionalKey(PlanGeneration),
}).annotate({ identifier: "TrainingPlan" });

export type TrainingPlan = typeof TrainingPlan.Type;

/** Request payload for `PUT /plan`. */
export const PutTrainingPlanRequest = Schema.Struct({
  /** An absent key and `null` both give a plan without a goal race. */
  goalRace: Schema.NullOr(GoalRace).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  blockWeeks: Schema.Array(PlanBlockWeek),
  adaptations: Schema.Array(PlanAdaptation),
  /**
   * The revision that the change starts from. 0 writes only when no plan
   * exists. An absent value replaces each stored plan.
   */
  baseRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).annotate({ identifier: "PutTrainingPlanRequest" });

export type PutTrainingPlanRequest = typeof PutTrainingPlanRequest.Type;

/** Response returned by `GET /plan` and `PUT /plan`. */
export const TrainingPlanDocument = Schema.Struct({
  version: Version,
  plan: Schema.NullOr(TrainingPlan),
}).annotate({ identifier: "TrainingPlanDocument" });

export type TrainingPlanDocument = typeof TrainingPlanDocument.Type;
