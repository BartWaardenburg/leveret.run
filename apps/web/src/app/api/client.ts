/**
 * The shared client, errors, tags, result helpers and read wrapper used by the
 * domain query modules.
 */
import { LeveretApi } from "@leveret/contract/Api";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
  Unauthorized,
} from "@leveret/contract/Errors";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { HtmlFiles } from "effect/ui/html";
import { asUser, pageClient, SessionReplies } from "../pageUser.ts";
import { PasskeyFailed } from "../passkeys.ts";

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
export class SignedOut extends Schema.TaggedError<SignedOut>()("@leveret/web/SignedOut", {}) {}

/** The API did not answer, answered 5xx, or sent a body that did not decode. */
export class ApiUnavailable extends Schema.TaggedError<ApiUnavailable>()(
  "@leveret/web/ApiUnavailable",
  {},
) {}

/** The signed-in user has no run with this id. */
export class RunMissing extends Schema.TaggedError<RunMissing>()("@leveret/web/RunMissing", {
  runId: Schema.String,
}) {}

/** A failure of a protected read: the user is signed out, or the API is down. */
export const ReadError = Schema.Union([SignedOut, ApiUnavailable]);

/** Maps an error of the API client to the error that a page shows. */
export const readError = (error: unknown): SignedOut | ApiUnavailable =>
  Schema.is(Unauthorized)(error) ? new SignedOut() : new ApiUnavailable();

/** The time that a write or a slow request waits for its answer. */
const ANSWER_LIMIT = "20 seconds";

/** The time that a read of a run or of the run list waits. These answers can hold many samples. */
export const LARGE_READ_LIMIT = "45 seconds";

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
export const userRead =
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
 * The arguments of a protected read. `userId` gives each user a separate
 * cache entry, and it names the user of the read, so the `/api` proxy refuses
 * a read when the session belongs to another user.
 */
export const UserArgs = { userId: Schema.String };

/** The query arguments of a component whose props hold the user. */
export const userQueryArgs = ({
  props,
}: {
  readonly props: { readonly userId: string };
}): { readonly userId: string } => ({ userId: props.userId });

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
