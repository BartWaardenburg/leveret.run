/**
 * The workout for today and the plan to the goal race, which the server makes
 * from rules (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * An absent value is an absent key and never `null`, as in `Workouts.ts`.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { GoalRace, PlanPhase, TrainingPlan } from "./Plan.ts";
import { PreparedStep } from "./PreparedRun.ts";
import { TemplateSource, WorkoutSource } from "./ScheduledRuns.ts";
import { Workout, WorkoutFamily } from "./Workout.ts";
import { EntityId, IsoDate, PLAN_ITEMS_VERSION, PlannedTotals } from "./Workouts.ts";

/** The version of the generation rules. A change of a rule or of a number changes it. */
export const GENERATION_RULES_VERSION = "rules-v3";

const Version = Schema.Literal(PLAN_ITEMS_VERSION).check(Schema.isInt());

/** One workout that the server suggests for a day. */
export const WorkoutCandidate = Schema.Struct({
  /** The source for `PUT /scheduled-runs/:scheduledRunId`. */
  source: TemplateSource,
  workout: Workout,
  /** The steps with absolute targets. Empty without a critical power. */
  steps: Schema.Array(PreparedStep),
  totals: PlannedTotals,
  /** The rule of ADR 0011 that gave the workout, for a test or a log. */
  rule: Schema.NonEmptyString,
}).annotate({ identifier: "WorkoutCandidate" });

export type WorkoutCandidate = typeof WorkoutCandidate.Type;

/** Request payload for `POST /workouts/today`. */
export const TodaySuggestionRequest = Schema.Struct({
  /** Today or a later day. An absent value takes today in the zone of the runner. */
  date: Schema.optionalKey(IsoDate),
}).annotate({ identifier: "TodaySuggestionRequest" });

export type TodaySuggestionRequest = typeof TodaySuggestionRequest.Type;

/** The workouts that fit a day, the best one first. */
export const TodaySuggestionDocument = Schema.Struct({
  version: Version,
  date: IsoDate,
  rulesVersion: Schema.NonEmptyString,
  /**
   * The form at the end of the day before. Absent without a recorded run, and
   * when a run before the day does not read.
   */
  form: Schema.optionalKey(Schema.Finite),
  /**
   * The load that the week of the day still has room for. Absent without a
   * critical power, and when a run of the week does not read.
   */
  weekLoadLeft: Schema.optionalKey(Schema.Finite),
  /** Empty when the day has its run, or when a day of rest fits better. */
  candidates: Schema.Array(WorkoutCandidate),
  /**
   * The scheduled and the recorded runs that the server could not read. Each
   * one keeps its day. One without a day limits no day.
   */
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "TodaySuggestionDocument" });

export type TodaySuggestionDocument = typeof TodaySuggestionDocument.Type;

/**
 * What a generation changes in one week. The load, the long run and the
 * number are those of the planned runs that the runner did not skip, as the
 * calendar shows them. The budget of a week is in `plan.blockWeeks`.
 */
export const PlanWeekDiff = Schema.Struct({
  weekStart: IsoDate,
  phase: PlanPhase,
  loadBefore: Schema.Finite,
  loadAfter: Schema.Finite,
  /** The distance of the longest run. 0 when no run has a known distance. */
  longKmBefore: Schema.Finite,
  longKmAfter: Schema.Finite,
  runsBefore: Schema.Int,
  runsAfter: Schema.Int,
  /** The runs of `runsAfter` that the generation does not touch, also the ones that do not read. */
  kept: Schema.Int,
  /** The rise of fitness in this week with the plan, in points. */
  fitnessRise: Schema.Finite,
}).annotate({ identifier: "PlanWeekDiff" });

export type PlanWeekDiff = typeof PlanWeekDiff.Type;

/** A run of the plan in the difference of a generation. */
export const PlanRun = Schema.Struct({
  /** The identifier of the scheduled run. */
  id: EntityId,
  date: IsoDate,
  source: WorkoutSource,
  name: Schema.NonEmptyString,
  family: WorkoutFamily,
  totals: PlannedTotals,
}).annotate({ identifier: "PlanRun" });

export type PlanRun = typeof PlanRun.Type;

/** A run that keeps its identifier and gets another day or workout. */
export const PlanRunChange = Schema.Struct({
  before: PlanRun,
  after: PlanRun,
}).annotate({ identifier: "PlanRunChange" });

export type PlanRunChange = typeof PlanRunChange.Type;

/**
 * A plan with a goal race. It has the JSON of `TrainingPlan` without a `null`,
 * so a generated Swift type can read it.
 */
export const GeneratedPlan = Schema.Struct({
  ...TrainingPlan.fields,
  goalRace: GoalRace,
}).annotate({ identifier: "GeneratedPlan" });

export type GeneratedPlan = typeof GeneratedPlan.Type;

/** Request payload for `POST /plan/generate`. */
export const GeneratePlanRequest = Schema.Struct({
  /** Absent: a dry run, which writes nothing. Present: writes the difference of that dry run. */
  applyToken: Schema.optionalKey(Schema.NonEmptyString),
}).annotate({ identifier: "GeneratePlanRequest" });

export type GeneratePlanRequest = typeof GeneratePlanRequest.Type;

/** The difference between the stored plan and the plan that the rules give. */
export const GeneratePlanResponse = Schema.Struct({
  version: Version,
  rulesVersion: Schema.NonEmptyString,
  /** `true` after a write. */
  applied: Schema.Boolean,
  /** The token that applies this difference. It stops at the first change of the difference. */
  applyToken: Schema.NonEmptyString,
  weeks: Schema.Array(PlanWeekDiff),
  added: Schema.Array(PlanRun),
  changed: Schema.Array(PlanRunChange),
  removed: Schema.Array(PlanRun),
  /** The plan with the new weeks. After a dry run, the store does not hold it. */
  plan: GeneratedPlan,
  /** The runs that the server could not read, as in `TodaySuggestionDocument`. */
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "GeneratePlanResponse" });

export type GeneratePlanResponse = typeof GeneratePlanResponse.Type;
