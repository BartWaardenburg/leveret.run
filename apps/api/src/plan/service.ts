/**
 * The plan of a runner: saved workouts, the catalogue and scheduled runs.
 * The HTTP API and the MCP tools call these functions, so both give the same
 * documents and the same refusals.
 */
import { InternalError, type PlanRefusedError } from "@leveret/contract/Errors";
import type { GeneratePlanResponse, TodaySuggestionDocument } from "@leveret/contract/Generation";
import {
  type DeleteScheduledRunResponse,
  MAX_SCHEDULE_RANGE_DAYS,
  type PutScheduledRunRequest,
  ScheduledRun,
  type ScheduledRunBatchResponse,
  type ScheduledRunListDocument,
  type ScheduledRunOperation,
  type ScheduledRunResponse,
  type StoredScheduledRun,
} from "@leveret/contract/ScheduledRuns";
import {
  type CatalogueTemplate,
  type DeleteWorkoutResponse,
  PLAN_ITEMS_VERSION,
  type PutWorkoutRequest,
  SavedWorkout,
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
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import { daysBetween, isCalendarDate } from "../time/localDate.ts";
import {
  type ApplyScheduledRunsResult,
  type DateRange,
  type DeleteEntityResult,
  type PlanContext,
  type PreparedSource,
  PlanWriteError,
  type PutWorkoutResult,
  type StoredList,
} from "../userStore/schema.ts";
import { presentList } from "../http/documents.ts";
import { stepsOf, toScheduledRun } from "./present.ts";

/** The plan storage of the user store, scoped by the authenticated user. */
export interface PlanBackend {
  readonly listWorkouts: (
    userId: string,
    includeDeleted: boolean,
  ) => Effect.Effect<StoredList<SavedWorkout>, InternalError>;
  readonly putWorkout: (
    userId: string,
    workoutId: string,
    request: PutWorkoutRequest,
    nowMs: number,
  ) => Effect.Effect<PutWorkoutResult, PlanWriteError | InternalError>;
  readonly deleteWorkout: (
    userId: string,
    workoutId: string,
    baseRevision: number,
    nowMs: number,
  ) => Effect.Effect<DeleteEntityResult | null, PlanWriteError | InternalError>;
  /** The scheduled runs of a range, or all of them with `null`. */
  readonly listScheduledRuns: (
    userId: string,
    range: DateRange | null,
  ) => Effect.Effect<StoredList<StoredScheduledRun>, InternalError>;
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
  /** A dry run without a token, or the write of the dry run with that token. */
  readonly generatePlan: (
    userId: string,
    applyToken: string | null,
    nowMs: number,
  ) => Effect.Effect<GeneratePlanResponse, PlanRefusedError | PlanWriteError | InternalError>;
  /** The workouts for a day, or for today with `null`. The answer is `null` for a day before today. */
  readonly suggestForDay: (
    userId: string,
    date: string | null,
    nowMs: number,
  ) => Effect.Effect<TodaySuggestionDocument | null, InternalError>;
}

/** The saved workouts without the deleted ones. */
export const workoutList = (
  plan: PlanBackend,
  userId: string,
): Effect.Effect<WorkoutListDocument, InternalError> =>
  Effect.map(plan.listWorkouts(userId, false), (workouts) => {
    const { items, unreadable } = presentList(workouts, SavedWorkout, identity);
    return { version: PLAN_ITEMS_VERSION, workouts: items, ...unreadable };
  });

/** The critical power key of a document. A runner without a critical power has no key. */
const cpWattsOf = ({ cpWatts }: PlanContext): { readonly cpWatts?: number } =>
  cpWatts === null ? {} : { cpWatts };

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
      ...cpWattsOf(context),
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
  baseRevision: number,
): Effect.Effect<DeleteWorkoutResponse | null, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const deleted = yield* plan.deleteWorkout(userId, workoutId, baseRevision, nowMs);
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
    const runs = yield* Effect.forEach(stored.items, (run) => toScheduledRun(run, context));
    const { items, unreadable } = presentList({ ...stored, items: runs }, ScheduledRun, identity);
    return {
      version: PLAN_ITEMS_VERSION,
      today: context.today,
      timeZone: context.timeZone,
      ...cpWattsOf(context),
      runs: items,
      ...unreadable,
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
    return { version: PLAN_ITEMS_VERSION, ...result };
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

/** Makes a dry run of the plan, or writes the dry run with the token. */
export const generateRunnerPlan = (
  plan: PlanBackend,
  userId: string,
  applyToken: string | undefined,
): Effect.Effect<GeneratePlanResponse, PlanRefusedError | PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    return yield* plan.generatePlan(userId, applyToken ?? null, nowMs);
  });

/** Suggests workouts for a day from today to the last day of a list request. */
export const suggestWorkouts = (
  plan: PlanBackend,
  userId: string,
  date: string | undefined,
): Effect.Effect<TodaySuggestionDocument, PlanWriteError | InternalError> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (date !== undefined) {
      const { today } = yield* plan.getPlanContext(userId, nowMs);
      if (!isCalendarDate(date) || daysBetween(today, date) > MAX_SCHEDULE_RANGE_DAYS) {
        return yield* new PlanWriteError({
          code: "invalid",
          message: `date must be a day of the calendar, at most ${MAX_SCHEDULE_RANGE_DAYS} days from today.`,
        });
      }
    }
    const suggestion = yield* plan.suggestForDay(userId, date ?? null, nowMs);
    return suggestion === null
      ? yield* new PlanWriteError({ code: "invalid", message: "date must not be before today." })
      : suggestion;
  });
