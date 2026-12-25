/**
 * The API of Leveret as the pages see it: the typed client of `LeveretApi`,
 * the errors that a page tells apart, and the queries that pages list.
 * The client calls the API through the `HttpClient` that the entry module
 * provides: the service binding on the server, the `/api` proxy in the browser.
 */
import { AccountDeletionStatus, AccountSessionsDocument } from "@leveret/contract/Account";
import { type ExportArchive, ExportArchivesDocument } from "@leveret/contract/AccountExport";
import { LeveretApi } from "@leveret/contract/Api";
import {
  AccountPasskeysDocument,
  PasskeyLoginVerifyRequest,
  PasskeyRegisterVerifyRequest,
  SessionInfoResponse,
} from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
  Unauthorized,
} from "@leveret/contract/Errors";
import { TodaySuggestionDocument } from "@leveret/contract/Generation";
import { MapManifest } from "@leveret/contract/Maps";
import { McpTokensDocument } from "@leveret/contract/Mcp";
import { TrainingPlanDocument } from "@leveret/contract/Plan";
import { PredictionDocument } from "@leveret/contract/Prediction";
import { RecordsDocument } from "@leveret/contract/Records";
import { RouteListDocument } from "@leveret/contract/Routes";
import { RouterStatus } from "@leveret/contract/Routing";
import {
  FitnessReportDocument,
  RunComparisonDocument,
  RunDeleteEffect,
  RunDetailDocument,
  RunListDocument,
  RunTrashDocument,
} from "@leveret/contract/Runs";
import { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import { SettingsDocument } from "@leveret/contract/Settings";
import { ShoeListDocument } from "@leveret/contract/Shoes";
import { StretchListDocument } from "@leveret/contract/Stretches";
import { WorkoutListDocument } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { HtmlFiles } from "effect/ui/html";
import { LIST_ORDER, withKeptItems } from "./keptItems.ts";
import {
  asUser,
  EndedInRender,
  PAGE_USER_PARAMETER,
  pageClient,
  SessionReplies,
} from "./pageUser.ts";
import { PasskeyFailed } from "./passkeys.ts";
import { addDays, isoDateOf } from "./plan.ts";
import { readMarker } from "./sessionMarker.ts";

/** The typed client of `LeveretApi`. */
export class LeveretClient extends Context.Service<
  LeveretClient,
  HttpApiClient.ForApi<typeof LeveretApi>
>()("@leveret/web/LeveretClient") {
  static readonly layer = Layer.effect(
    LeveretClient,
    Effect.flatMap(SessionReplies, (replies) =>
      HttpApiClient.make(LeveretApi, { transformClient: pageClient(replies) }),
    ),
  ).pipe(Layer.provide(SessionReplies.layer));
}

/** The API answered 401: the browser has no valid session. */
class SignedOut extends Schema.TaggedError<SignedOut>()("@leveret/web/SignedOut", {}) {}

/** The API did not answer, answered 5xx, or sent a body that did not decode. */
export class ApiUnavailable extends Schema.TaggedError<ApiUnavailable>()(
  "@leveret/web/ApiUnavailable",
  {},
) {}

/** The signed-in user has no run with this id. */
class RunMissing extends Schema.TaggedError<RunMissing>()("@leveret/web/RunMissing", {
  runId: Schema.String,
}) {}

/** A failure of a protected read: the user is signed out, or the API is down. */
const ReadError = Schema.Union([SignedOut, ApiUnavailable]);

/** Maps an error of the API client to the error that a page shows. */
const readError = (error: unknown): SignedOut | ApiUnavailable =>
  Schema.is(Unauthorized)(error) ? new SignedOut() : new ApiUnavailable();

/** The time that a write or a slow request waits for its answer. */
const ANSWER_LIMIT = "20 seconds";

/** The time that a read of a run or of the run list waits. These answers can hold many samples. */
const LARGE_READ_LIMIT = "45 seconds";

/**
 * Ends a request without an answer as a failure, so no page waits forever.
 * The server can still do the write. So a write that uses this must be safe to
 * send again, or its page must tell the runner what to check first, as after a
 * new account.
 */
export const withAnswerLimit =
  (limit: Duration.Input = ANSWER_LIMIT) =>
  <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E | ApiUnavailable, R> =>
    Effect.timeoutOrElse(request, {
      duration: limit,
      orElse: () => Effect.fail(new ApiUnavailable()),
    });

/**
 * Ends a read in the name of the user of the page: with a time limit and with
 * the errors that a page shows. A read without an answer ends as `ApiUnavailable`.
 */
const userRead =
  (userId: string, limit: Duration.Input = ANSWER_LIMIT) =>
  <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, SignedOut | ApiUnavailable, R> =>
    request.pipe(withAnswerLimit(limit), Effect.mapError(readError), asUser(userId));

/** Tells if a read failed for want of a session or of an answer, and not because of the data. */
const isTemporary = Schema.is(ReadError);

/**
 * The result that a page shows and that its handlers use. A read without a
 * session or without an answer keeps the last value, so the forms below it
 * keep their unsaved changes.
 */
export const keptResult = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): AsyncResult.AsyncResult<A, E> =>
  AsyncResult.isFailure(result) && Option.exists(AsyncResult.error(result), isTemporary)
    ? Option.getOrElse(result.previousSuccess, () => result)
    : result;

/** The value that a page shows and that its handlers use, or `null` without one. */
export const shownValue = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | null => {
  const kept = keptResult(result);
  return AsyncResult.isSuccess(kept) ? kept.value : null;
};

/** The shown runs of a run list, or `null` without one. */
export const shownRuns = (
  result: AsyncResult.AsyncResult<Pick<RunListDocument, "runs">, unknown>,
): RunListDocument["runs"] | null => shownValue(result)?.runs ?? null;

/** The shown settings, or `null` without them. */
export const shownSettings = (
  result: AsyncResult.AsyncResult<Pick<SettingsDocument, "settings">, unknown>,
): SettingsDocument["settings"] | null => shownValue(result)?.settings ?? null;

/** Tells if the shown value is older than the last read, because that read failed. */
export const isOld = (result: AsyncResult.AsyncResult<unknown, unknown>): boolean =>
  AsyncResult.isFailure(result) && shownValue(result) !== null;

/** Tells if a read failed and there is no earlier value to show. */
export const isNotLoaded = (result: AsyncResult.AsyncResult<unknown, unknown>): boolean =>
  AsyncResult.isFailure(result) && shownValue(result) === null;

/** The queries that show the session of the user. */
export const SessionTag = Query.Tag("leveret/session");

/** The queries that show runs, fitness or critical power. An import makes them stale. */
export const RunsTag = Query.Tag("leveret/runs");

/** The queries that show the shoes of the user. A run edit changes the mileage. */
export const ShoesTag = Query.Tag("leveret/shoes");

/** The queries that show the saved routes. */
export const RoutesTag = Query.Tag("leveret/routes");

/** The queries that show the Personal Stretches. */
export const StretchesTag = Query.Tag("leveret/stretches");

/** The queries that show the settings of the user. */
export const SettingsTag = Query.Tag("leveret/settings");

/** The query that shows the persisted training plan. */
export const PlanTag = Query.Tag("leveret/plan");

/** The queries that show the saved workouts. */
export const WorkoutsTag = Query.Tag("leveret/workouts");

/** The queries that show the scheduled runs. A run, a route and a setting can change them. */
export const ScheduleTag = Query.Tag("leveret/schedule");

/** The queries that show the account: the active sessions and the deletion state. */
export const AccountTag = Query.Tag("leveret/account");

/**
 * The browser path of a download. It names the user of the page, because a
 * link sends no header: the `/api` proxy refuses the download when the
 * session belongs to another user.
 */
const downloadHref = (path: string, userId: string): string =>
  `/api${path}${Str.includes("?")(path) ? "&" : "?"}${PAGE_USER_PARAMETER}=${encodeURIComponent(userId)}`;

/**
 * The browser path of the original recording of a run. The `/api` proxy
 * forwards the `content-disposition` header of the API, so a link with the
 * `download` attribute saves the file under its original name.
 */
export const runExportHref = (runId: string, userId: string): string =>
  downloadHref(`/runs/${encodeURIComponent(runId)}/export`, userId);

/** The browser path of the JSON document with all data of the user. */
export const accountExportHref = (userId: string): string =>
  downloadHref("/account/export", userId);

/** The browser path of an archive of the account export. */
export const exportArchiveHref = (archive: ExportArchive, userId: string): string =>
  downloadHref(archive.href, userId);

/**
 * The map tiles that the API serves. The manifest is public, so a page reads
 * it without a session, and it changes only when an operator uploads a new
 * archive.
 */
export class GetMapManifest extends Query.Service<GetMapManifest>()("leveret/GetMapManifest", {
  success: MapManifest,
  error: ApiUnavailable,
  staleTime: "5 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        client.map.manifest().pipe(
          withAnswerLimit(),
          Effect.mapError(() => new ApiUnavailable()),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The answer of a session check whose session ended during the server render. */
const ENDED = "ended";

/**
 * The answer of a session check: the session, `null` without one, or `ENDED`,
 * and the session marker that the answer belongs to. A server render has no
 * marker.
 */
export const SessionAnswer = Schema.Struct({
  session: Schema.NullOr(Schema.Union([SessionInfoResponse, Schema.Literal(ENDED)])),
  marker: Schema.NullOr(Schema.String),
});

export type SessionAnswer = typeof SessionAnswer.Type;

/** The answer of a browser whose user signed out. */
export const noSession = (): SessionAnswer => ({ session: null, marker: readMarker() });

/** The user of a session check, or `null` when it found no active session. */
export const sessionUserId = ({ session }: SessionAnswer): string | null =>
  session === null || session === ENDED ? null : session.userId;

/** Tells if the session ended during the server render of the page. */
export const endedInRender = ({ session }: SessionAnswer): boolean => session === ENDED;

/**
 * Asks the API for the session. A tab that writes a new marker during the
 * request can change the session after the API read it, so the request then
 * runs again.
 */
export const askSession = (
  client: LeveretClient["Service"],
): Effect.Effect<SessionAnswer, ApiUnavailable> =>
  Effect.gen(function* () {
    const marker = readMarker();
    const session = yield* client.auth.session().pipe(
      withAnswerLimit(),
      Effect.catch((error) =>
        Schema.is(Unauthorized)(error) ? Effect.succeed(null) : Effect.fail(new ApiUnavailable()),
      ),
    );
    return readMarker() === marker ? { session, marker } : yield* askSession(client);
  });

/** The session of the browser. */
export class GetSession extends Query.Service<GetSession>()("leveret/GetSession", {
  success: SessionAnswer,
  error: ApiUnavailable,
  staleTime: "1 minute",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        Effect.gen(function* () {
          return (yield* EndedInRender)
            ? { session: ENDED, marker: null }
            : yield* askSession(client);
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The arguments of a protected read. `userId` gives each user a separate
 * cache entry, and it names the user of the read, so the `/api` proxy refuses
 * a read when the session belongs to another user.
 */
const UserArgs = { userId: Schema.String };

/** The query arguments of a component whose props hold the user. */
export const userQueryArgs = ({
  props,
}: {
  readonly props: { readonly userId: string };
}): { readonly userId: string } => ({ userId: props.userId });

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

/** The shoes of the user, retired shoes included. */
export class ListShoes extends Query.Service<ListShoes>()("leveret/ListShoes", {
  args: UserArgs,
  success: ShoeListDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [ShoesTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.shoes.list();
          const earlier = shownValue(yield* ListShoes.peek({ userId }));
          return {
            ...document,
            shoes: withKeptItems(
              document.shoes,
              document.unreadableIds,
              earlier?.shoes,
              LIST_ORDER.shoes,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The saved routes of the user, with the average speed of the recent runs. */
export class ListRoutes extends Query.Service<ListRoutes>()("leveret/ListRoutes", {
  args: UserArgs,
  success: RouteListDocument,
  error: ReadError,
  staleTime: "1 minute",
  tags: [RoutesTag, RunsTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.routes.list();
          const earlier = shownValue(yield* ListRoutes.peek({ userId }));
          return {
            ...document,
            routes: withKeptItems(
              document.routes,
              document.unreadableIds,
              earlier?.routes,
              LIST_ORDER.newestChange,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The state of the routing service: ready, starting, down, or not set up.
 * The route builder reads it when it opens.
 */
export class GetRouterStatus extends Query.Service<GetRouterStatus>()("leveret/GetRouterStatus", {
  args: UserArgs,
  success: RouterStatus,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.routes.router().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The time between two reads while the server searches runs for attempts, and after a failed read. */
const SEARCH_READ = { next: "5 seconds", afterFailure: "15 seconds" } as const;

/** Reads the stretches again while the search for the attempts of one is not complete. */
const searchInterval = (
  result: AsyncResult.AsyncResult<StretchListDocument, unknown>,
): Duration.Input | undefined =>
  Arr.some(shownValue(result)?.stretches ?? [], ({ matching }) => matching === "pending")
    ? AsyncResult.isSuccess(result)
      ? SEARCH_READ.next
      : SEARCH_READ.afterFailure
    : undefined;

/** The Personal Stretches of the user with their attempts. */
export class ListStretches extends Query.Service<ListStretches>()("leveret/ListStretches", {
  args: UserArgs,
  success: StretchListDocument,
  error: ReadError,
  staleTime: "1 minute",
  // A change of a run changes its attempts.
  tags: [StretchesTag, RunsTag, SessionTag],
  refetchInterval: searchInterval,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) =>
        Effect.gen(function* () {
          const document = yield* client.stretches.list();
          const earlier = shownValue(yield* ListStretches.peek({ userId }));
          return {
            ...document,
            stretches: withKeptItems(
              document.stretches,
              document.unreadableIds,
              earlier?.stretches,
              LIST_ORDER.newestChange,
            ),
          };
        }).pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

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

/** The active web, phone and watch sessions of the user. */
export class ListAccountSessions extends Query.Service<ListAccountSessions>()(
  "leveret/ListAccountSessions",
  {
    args: UserArgs,
    success: AccountSessionsDocument,
    error: ReadError,
    staleTime: "30 seconds",
    tags: [AccountTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.account.sessions().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The passkeys of the user. */
export class ListPasskeys extends Query.Service<ListPasskeys>()("leveret/ListPasskeys", {
  args: UserArgs,
  success: AccountPasskeysDocument,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [AccountTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.account.listPasskeys().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The MCP tokens of the user and the recent MCP calls. */
export class ListMcpTokens extends Query.Service<ListMcpTokens>()("leveret/ListMcpTokens", {
  args: UserArgs,
  success: McpTokensDocument,
  error: ReadError,
  staleTime: "30 seconds",
  tags: [AccountTag, SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.account.listMcpTokens().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The archives with the recordings and the samples of the runs of the user. */
export class ListExportArchives extends Query.Service<ListExportArchives>()(
  "leveret/ListExportArchives",
  {
    args: UserArgs,
    success: ExportArchivesDocument,
    error: ReadError,
    staleTime: "30 seconds",
    tags: [AccountTag, RunsTag, SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.account.exportArchives().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The scheduled deletion of the account and the counts of the data that it removes. */
export class GetAccountDeletion extends Query.Service<GetAccountDeletion>()(
  "leveret/GetAccountDeletion",
  {
    args: UserArgs,
    success: AccountDeletionStatus,
    error: ReadError,
    staleTime: "30 seconds",
    tags: [
      AccountTag,
      RunsTag,
      ShoesTag,
      RoutesTag,
      StretchesTag,
      PlanTag,
      WorkoutsTag,
      ScheduleTag,
      SessionTag,
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId }) => client.account.getDeletion().pipe(userRead(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Tells if a write failed because another device changed the document first. */
export const isConflict: (error: unknown) => boolean = Schema.is(ConflictError);

/** Tells if a write failed because the document does not exist any more. */
export const isMissing: (error: unknown) => boolean = Schema.is(NotFoundError);

/**
 * The text of a failed write: the message of a 400 answer or of a failed
 * passkey, a note for a rate limit or an ended session, a missing record, a file that the browser could not read, or the
 * API alert.
 */
export const writeFailureText = (error: unknown): string => {
  if (Schema.is(BadRequestError)(error) || Schema.is(PasskeyFailed)(error)) {
    return error.message;
  }
  if (Schema.is(TooManyRequestsError)(error)) {
    return "Too many requests. Try again later.";
  }
  if (Schema.is(Unauthorized)(error)) {
    return "Signed out.";
  }
  if (Schema.is(NotFoundError)(error)) {
    return "Not found.";
  }
  if (error instanceof HtmlFiles.FileReadError) {
    return "The browser cannot read the file. Choose it again.";
  }
  return "Leveret does not answer.";
};

/** The body of a passkey check: the challenge and the credential JSON of the browser. */
type VerifyPayload = typeof PasskeyRegisterVerifyRequest.Type;

/** The request of one passkey check, with the body encoded by its contract schema. */
const verifyRequest = (
  action: "register" | "signIn",
  payload: VerifyPayload,
): Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError> =>
  action === "register"
    ? HttpClientRequest.schemaBodyJson(PasskeyRegisterVerifyRequest)(
        HttpClientRequest.post("/auth/passkey/register/verify"),
        payload,
      )
    : HttpClientRequest.schemaBodyJson(PasskeyLoginVerifyRequest)(
        HttpClientRequest.post("/auth/passkey/login/verify"),
        payload,
      );

/**
 * Sends a passkey check to the API and reads the new session. The `/api`
 * proxy removes the `sessionToken` field, so the answer decodes as the
 * session info of the contract. The browser keeps the `HttpOnly` cookie.
 */
export const verifyPasskey = (
  action: "register" | "signIn",
  payload: VerifyPayload,
): Effect.Effect<
  typeof SessionInfoResponse.Type,
  BadRequestError | Unauthorized | TooManyRequestsError | ApiUnavailable,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* verifyRequest(action, payload).pipe(
      Effect.flatMap(client.execute),
      Effect.mapError(() => new ApiUnavailable()),
    );
    const decode = <A, I>(schema: Schema.Codec<A, I>) =>
      HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(() => new ApiUnavailable()),
      );
    if (response.status >= 200 && response.status < 300) {
      return yield* decode(SessionInfoResponse);
    }
    if (response.status === 400) {
      return yield* Effect.flatMap(decode(BadRequestError), Effect.fail);
    }
    if (response.status === 401) {
      return yield* Effect.flatMap(decode(Unauthorized), Effect.fail);
    }
    if (response.status === 429) {
      return yield* Effect.flatMap(decode(TooManyRequestsError), Effect.fail);
    }
    return yield* new ApiUnavailable();
  });
