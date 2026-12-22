/**
 * The plan of a runner: saved workouts, the catalogue and scheduled runs.
 * The HTTP API and the MCP tools call these functions, so both give the same
 * documents and the same refusals.
 */
import { InternalError } from "@leveret/contract/Errors";
import type { PreparedStep } from "@leveret/contract/PreparedRun";
import {
  type DeleteScheduledRunResponse,
  MAX_SCHEDULE_RANGE_DAYS,
  type PlannedForRun,
  type PutScheduledRunRequest,
  type ScheduledRun,
  type ScheduledRunBatchResponse,
  type ScheduledRunListDocument,
  type ScheduledRunOperation,
  type ScheduledRunResponse,
  type StoredScheduledRun,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import {
  type CatalogueTemplate,
  type DeleteWorkoutResponse,
  PLAN_ITEMS_VERSION,
  type PutWorkoutRequest,
  type SavedWorkout,
  type WorkoutCatalogueDocument,
  type WorkoutListDocument,
  type WorkoutResponse,
} from "@leveret/contract/Workouts";
import { instantiate, TEMPLATES } from "@leveret/workouts/catalogue/index";
import type { WorkoutTemplate } from "@leveret/workouts/catalogue/template";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { daysBetween, isCalendarDate } from "../time/localDate.ts";
import {
  type ApplyScheduledRunsResult,
  type DateRange,
  type DeleteEntityResult,
  type PlanContext,
  type PlannedSource,
  type PreparedSource,
  PlanWriteError,
  type PutWorkoutResult,
} from "../userStore/schema.ts";
import { compileForRunner } from "./compile.ts";

/** The plan storage of the user store, scoped by the authenticated user. */
export interface PlanBackend {
  readonly listWorkouts: (
    userId: string,
    includeDeleted: boolean,
  ) => Effect.Effect<ReadonlyArray<SavedWorkout>, InternalError>;
  readonly putWorkout: (
    userId: string,
    workoutId: string,
    request: PutWorkoutRequest,
    nowMs: number,
  ) => Effect.Effect<PutWorkoutResult, PlanWriteError | InternalError>;
  readonly deleteWorkout: (
    userId: string,
    workoutId: string,
    nowMs: number,
  ) => Effect.Effect<DeleteEntityResult | null, InternalError>;
  /** The scheduled runs of a range, or all of them with `null`. */
  readonly listScheduledRuns: (
    userId: string,
    range: DateRange | null,
  ) => Effect.Effect<ReadonlyArray<StoredScheduledRun>, InternalError>;
  readonly applyScheduledRuns: (
    userId: string,
    operations: ReadonlyArray<ScheduledRunOperation>,
    nowMs: number,
  ) => Effect.Effect<ApplyScheduledRunsResult, PlanWriteError | InternalError>;
  readonly getPlanContext: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<PlanContext, InternalError>;
  readonly getPreparedSource: (
    userId: string,
    nowMs: number,
  ) => Effect.Effect<PreparedSource, InternalError>;
  readonly getPlannedForRun: (
    userId: string,
    runId: string,
    nowMs: number,
  ) => Effect.Effect<PlannedSource | null, InternalError>;
}

/** The steps for the runner of today. A workout that does not compile gives no steps. */
const stepsOf = (
  workout: Workout,
  context: PlanContext,
): Effect.Effect<ReadonlyArray<PreparedStep>> =>
  compileForRunner(workout, {
    cpWatts: context.cpWatts,
    runId: workout.id,
    date: context.today,
  }).pipe(
    Effect.map((run) => run?.steps ?? []),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("A workout does not compile", {
          workoutId: workout.id,
          code: error.code,
        }),
        [],
      ),
    ),
  );

const toScheduledRun = (
  run: StoredScheduledRun,
  context: PlanContext,
): Effect.Effect<ScheduledRun> =>
  Effect.map(stepsOf(run.workout, context), (steps) => ({
    ...run,
    steps,
    totals: plannedTotals(run.workout, context.cpWatts, context.speedMps),
  }));

/** The saved workouts without the deleted ones. */
export const workoutList = (
  plan: PlanBackend,
  userId: string,
): Effect.Effect<WorkoutListDocument, InternalError> =>
  Effect.map(plan.listWorkouts(userId, false), (workouts) => ({
    version: PLAN_ITEMS_VERSION,
    workouts,
  }));

const toCatalogueTemplate = (
  template: WorkoutTemplate,
  context: PlanContext,
): Effect.Effect<CatalogueTemplate, InternalError> =>
  Effect.gen(function* () {
    const defaultWorkout = yield* instantiate(template.id, {}).pipe(
      Effect.mapError((error) => new InternalError({ message: error.message })),
    );
    return {
      id: template.id,
      name: template.name,
      family: template.family,
      purpose: template.purpose,
      params: template.params,
      defaultWorkout,
      defaultTotals: plannedTotals(defaultWorkout, context.cpWatts, context.speedMps),
      defaultSteps: yield* stepsOf(defaultWorkout, context),
    };
  });

/** The templates with their default workouts, compiled for the runner. */
export const workoutCatalogue = (
  plan: PlanBackend,
  userId: string,
): Effect.Effect<WorkoutCatalogueDocument, InternalError> =>
  Effect.gen(function* () {
    const context = yield* plan.getPlanContext(userId, yield* Clock.currentTimeMillis);
    return {
      version: PLAN_ITEMS_VERSION,
      cpWatts: context.cpWatts,
      templates: yield* Effect.forEach(TEMPLATES, (template) =>
        toCatalogueTemplate(template, context),
      ),
    };
  });

/** Creates or changes a saved workout. */
export const saveWorkout = (
  plan: PlanBackend,
  userId: string,
  workoutId: string,
  request: PutWorkoutRequest,
): Effect.Effect<WorkoutResponse, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const result = yield* plan.putWorkout(userId, workoutId, request, nowMs);
    return {
      version: PLAN_ITEMS_VERSION,
      workout: result.workout,
      updatedScheduledRunIds: result.updatedScheduledRunIds,
    };
  });

/** Deletes a saved workout. The answer is `null` when it never existed. */
export const removeWorkout = (
  plan: PlanBackend,
  userId: string,
  workoutId: string,
): Effect.Effect<DeleteWorkoutResponse | null, InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const deleted = yield* plan.deleteWorkout(userId, workoutId, nowMs);
    return deleted === null
      ? null
      : {
          version: PLAN_ITEMS_VERSION,
          deletedWorkoutId: deleted.deletedId,
          changeSeq: deleted.changeSeq,
        };
  });

const rangeProblem = ({ from, to }: DateRange): string | null => {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    return "from and to must be days of the calendar.";
  }
  if (from > to) {
    return "from must not be after to.";
  }
  return daysBetween(from, to) > MAX_SCHEDULE_RANGE_DAYS
    ? `The range has at most ${MAX_SCHEDULE_RANGE_DAYS} days.`
    : null;
};

/** The scheduled runs of a date range. */
export const scheduledRunList = (
  plan: PlanBackend,
  userId: string,
  range: DateRange,
): Effect.Effect<ScheduledRunListDocument, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const problem = rangeProblem(range);
    if (problem !== null) {
      return yield* new PlanWriteError({ code: "invalid", message: problem });
    }
    const context = yield* plan.getPlanContext(userId, yield* Clock.currentTimeMillis);
    const stored = yield* plan.listScheduledRuns(userId, range);
    return {
      version: PLAN_ITEMS_VERSION,
      today: context.today,
      timeZone: context.timeZone,
      cpWatts: context.cpWatts,
      runs: yield* Effect.forEach(stored, (run) => toScheduledRun(run, context)),
    };
  });

/** Applies a batch of scheduled run writes, all of them or none. */
export const applyBatch = (
  plan: PlanBackend,
  userId: string,
  operations: ReadonlyArray<ScheduledRunOperation>,
): Effect.Effect<ScheduledRunBatchResponse, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const result = yield* plan.applyScheduledRuns(userId, operations, nowMs);
    const context = yield* plan.getPlanContext(userId, nowMs);
    return {
      version: PLAN_ITEMS_VERSION,
      runs: yield* Effect.forEach(result.runs, (run) => toScheduledRun(run, context)),
      deletedIds: result.deletedIds,
      changeSeq: result.changeSeq,
    };
  });

/** Creates or changes one scheduled run. */
export const scheduleRun = (
  plan: PlanBackend,
  userId: string,
  id: string,
  run: PutScheduledRunRequest,
): Effect.Effect<ScheduledRunResponse, PlanWriteError | InternalError> =>
  Effect.flatMap(applyBatch(plan, userId, [{ type: "put", id, run }]), (result) =>
    Option.match(Arr.head(result.runs), {
      onNone: () =>
        Effect.fail(new InternalError({ message: `Scheduled run ${id} is not in the store.` })),
      onSome: (saved) => Effect.succeed({ version: PLAN_ITEMS_VERSION, run: saved }),
    }),
  );

/** Deletes one scheduled run. */
export const removeScheduledRun = (
  plan: PlanBackend,
  userId: string,
  id: string,
  baseRevision: number,
): Effect.Effect<DeleteScheduledRunResponse, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const { changeSeq } = yield* plan.applyScheduledRuns(
      userId,
      [{ type: "delete", id, baseRevision }],
      nowMs,
    );
    return { version: PLAN_ITEMS_VERSION, deletedScheduledRunId: id, changeSeq };
  });

/** The plan of a recorded run for its review, or `null` for a run without a plan. */
export const plannedForRun = (
  plan: PlanBackend,
  userId: string,
  runId: string,
): Effect.Effect<PlannedForRun | null, InternalError> =>
  Effect.gen(function* () {
    const source = yield* plan.getPlannedForRun(userId, runId, yield* Clock.currentTimeMillis);
    if (source === null) {
      return null;
    }
    const { context, route, run } = source;
    return {
      scheduledRunId: run.id,
      date: run.date,
      workout: run.workout,
      totals: plannedTotals(run.workout, context.cpWatts, context.speedMps),
      route:
        route === null
          ? null
          : {
              id: route.id,
              name: route.name,
              distanceM: route.distanceM,
              polyline: route.polyline,
            },
    };
  });
