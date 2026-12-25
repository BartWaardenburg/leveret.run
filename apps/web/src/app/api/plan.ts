/** The settings, plan, prediction, workout and schedule queries of Leveret. */
import { TodaySuggestionDocument } from "@leveret/contract/Generation";
import { TrainingPlanDocument } from "@leveret/contract/Plan";
import { PredictionDocument } from "@leveret/contract/Prediction";
import { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import { SettingsDocument } from "@leveret/contract/Settings";
import { WorkoutListDocument } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { LIST_ORDER, withKeptItems } from "../keptItems.ts";
import { addDays, isoDateOf } from "../plan.ts";
import {
  LeveretClient,
  PlanTag,
  ReadError,
  RoutesTag,
  RunsTag,
  ScheduleTag,
  SessionTag,
  SettingsTag,
  shownValue,
  UserArgs,
  userRead,
  WorkoutsTag,
} from "./client.ts";

/** The shown settings, or `null` without them. */
export const shownSettings = (
  result: AsyncResult.AsyncResult<Pick<SettingsDocument, "settings">, unknown>,
): SettingsDocument["settings"] | null => shownValue(result)?.settings ?? null;

/** The settings of the user: units, power smoothing, auto-pause and the CP mode. */
export class GetSettings extends Query.Service<GetSettings>()("leveret/GetSettings", {
  args: UserArgs,
  success: SettingsDocument,
  error: ReadError,
  staleTime: "5 minutes",
  tags: [SettingsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.settings.get().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The persisted training plan of the user, or a document with `plan: null`. */
export class GetPlan extends Query.Service<GetPlan>()("leveret/GetPlan", {
  args: UserArgs,
  success: TrainingPlanDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [PlanTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.plan.get().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The race predictions of the user. A run, the goal race and the critical
 * power setting change them.
 */
export class GetPrediction extends Query.Service<GetPrediction>()("leveret/GetPrediction", {
  args: UserArgs,
  success: PredictionDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [RunsTag, SettingsTag, PlanTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.prediction.get().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The workouts that fit a day. The planned runs, the recorded runs, the plan
 * and the settings change them.
 */
export class GetTodaySuggestion extends Query.Service<GetTodaySuggestion>()(
  "leveret/GetTodaySuggestion",
  {
    args: { ...UserArgs, date: Schema.String },
    success: TodaySuggestionDocument,
    error: ReadError,
    staleTime: "1 minute",
    tags: [ScheduleTag, RunsTag, SettingsTag, PlanTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, date }) =>
        client.workouts.today({ payload: { date } }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The saved workouts of the user. */
export class ListWorkouts extends Query.Service<ListWorkouts>()("leveret/ListWorkouts", {
  args: UserArgs,
  success: WorkoutListDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [WorkoutsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.workouts.list();
          const earlier = shownValue(yield* ListWorkouts.peek({ userId }));
          return {
            ...document,
            workouts: withKeptItems(
              document.workouts,
              document.unreadableIds,
              earlier?.workouts,
              LIST_ORDER.workouts,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The scheduled runs of the user from one day to another, both included. The
 * totals of a run follow the critical power and the speed of the runner, and
 * an import can link a run, so the runs and the settings make it stale too.
 */
export class ListScheduledRuns extends Query.Service<ListScheduledRuns>()(
  "leveret/ListScheduledRuns",
  {
    args: { ...UserArgs, from: Schema.String, to: Schema.String },
    success: ScheduledRunListDocument,
    error: ReadError,
    staleTime: "1 minute",
    tags: [ScheduleTag, RunsTag, SettingsTag, RoutesTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, from, to }) =>
        Effect.gen(function* () {
          const document = yield* client.scheduledRuns.list({ query: { from, to } });
          const earlier = shownValue(yield* ListScheduledRuns.peek({ userId, from, to }));
          return {
            ...document,
            runs: withKeptItems(
              document.runs,
              document.unreadableIds,
              earlier?.runs,
              LIST_ORDER.scheduledRuns,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The days after today that `ListUpcomingRuns` reads. */
const UPCOMING_DAYS = 365;

/**
 * The scheduled runs from today on, for a year. The API names today in the
 * time zone of the runner, so the read needs no clock of the browser and the
 * server render has it. It starts a day before the UTC day, because a time
 * zone can be a day behind.
 */
export class ListUpcomingRuns extends Query.Service<ListUpcomingRuns>()(
  "leveret/ListUpcomingRuns",
  {
    args: UserArgs,
    success: ScheduledRunListDocument,
    error: ReadError,
    staleTime: "1 minute",
    tags: [ScheduleTag, RunsTag, SettingsTag, RoutesTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const utcDay = isoDateOf(yield* Clock.currentTimeMillis);
          const document = yield* client.scheduledRuns.list({
            query: { from: addDays(utcDay, -1), to: addDays(utcDay, UPCOMING_DAYS) },
          });
          const earlier = shownValue(yield* ListUpcomingRuns.peek({ userId }));
          const runs = withKeptItems(
            document.runs,
            document.unreadableIds,
            earlier?.runs,
            LIST_ORDER.scheduledRuns,
          );
          return { ...document, runs: Arr.filter(runs, ({ date }) => date >= document.today) };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}
