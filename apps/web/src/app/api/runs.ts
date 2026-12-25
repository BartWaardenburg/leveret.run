/** The run, fitness and record queries of Leveret. */
import { NotFoundError } from "@leveret/contract/Errors";
import { RecordsDocument } from "@leveret/contract/Records";
import {
  FitnessReportDocument,
  RunComparisonDocument,
  RunDeleteEffect,
  RunDetailDocument,
  RunListDocument,
  RunTrashDocument,
} from "@leveret/contract/Runs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { LIST_ORDER, withKeptItems } from "../keptItems.ts";
import { asUser } from "../pageUser.ts";
import {
  ApiUnavailable,
  LARGE_READ_LIMIT,
  LeveretClient,
  ReadError,
  readError,
  RunMissing,
  RunsTag,
  ScheduleTag,
  SessionTag,
  SettingsTag,
  shownValue,
  SignedOut,
  StretchesTag,
  UserArgs,
  userRead,
  withAnswerLimit,
} from "./client.ts";

/** The shown runs of a run list, or `null` without one. */
export const shownRuns = (
  result: AsyncResult.AsyncResult<Pick<RunListDocument, "runs">, unknown>,
): RunListDocument["runs"] | null => shownValue(result)?.runs ?? null;

/** The runs of the user, newest first. */
export class ListRuns extends Query.Service<ListRuns>()("leveret/ListRuns", {
  args: UserArgs,
  success: RunListDocument,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.runs.list();
          const earlier = shownValue(yield* ListRuns.peek({ userId }));
          return {
            ...document,
            runs: withKeptItems(
              document.runs,
              document.unreadableIds,
              earlier?.runs,
              LIST_ORDER.runs,
            ),
          };
        }).pipe(userRead(userId, LARGE_READ_LIMIT));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** One run with its 1 Hz samples. */
export class GetRun extends Query.Service<GetRun>()("leveret/GetRun", {
  args: { ...UserArgs, runId: Schema.String },
  success: RunDetailDocument,
  error: Schema.Union([SignedOut, ApiUnavailable, RunMissing]),
  staleTime: "5 minutes",
  tags: [RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId }) =>
        client.runs.detail({ params: { runId } }).pipe(
          withAnswerLimit(LARGE_READ_LIMIT),
          Effect.mapError((error) =>
            Schema.is(NotFoundError)(error) ? new RunMissing({ runId }) : readError(error),
          ),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** What a delete of a run changes in the values of the user. */
export class GetDeleteEffect extends Query.Service<GetDeleteEffect>()("leveret/GetDeleteEffect", {
  args: { ...UserArgs, runId: Schema.String },
  success: RunDeleteEffect,
  error: Schema.Union([SignedOut, ApiUnavailable, RunMissing]),
  staleTime: "30 seconds",
  tags: [RunsTag, StretchesTag, ScheduleTag, SettingsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId }) =>
        client.runs.deleteEffect({ params: { runId } }).pipe(
          withAnswerLimit(),
          Effect.mapError((error) =>
            Schema.is(NotFoundError)(error) ? new RunMissing({ runId }) : readError(error),
          ),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The deleted runs that a restore can bring back, the last deleted run first. */
export class ListRunTrash extends Query.Service<ListRunTrash>()("leveret/ListRunTrash", {
  args: UserArgs,
  success: RunTrashDocument,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.runs.trash().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The equal sessions, the last comparable run and the usual runs for one run. */
export class GetRunComparison extends Query.Service<GetRunComparison>()(
  "leveret/GetRunComparison",
  {
    args: { ...UserArgs, runId: Schema.String },
    success: RunComparisonDocument,
    error: Schema.Union([SignedOut, ApiUnavailable, RunMissing]),
    staleTime: "5 minutes",
    tags: [RunsTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId }) =>
        client.runs.comparison({ params: { runId } }).pipe(
          withAnswerLimit(LARGE_READ_LIMIT),
          Effect.mapError((error) =>
            Schema.is(NotFoundError)(error) ? new RunMissing({ runId }) : readError(error),
          ),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The critical power and the fitness, fatigue and form report. */
export class GetFitness extends Query.Service<GetFitness>()("leveret/GetFitness", {
  args: UserArgs,
  success: FitnessReportDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.fitness.report().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The Best Efforts of the user at the standard distances, all-time and this year. */
export class GetRecords extends Query.Service<GetRecords>()("leveret/GetRecords", {
  args: UserArgs,
  success: RecordsDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.records.list().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}
