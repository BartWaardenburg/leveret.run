/**
 * The API of Leveret as the pages see it: the typed client of `LeveretApi`,
 * the errors that a page tells apart, and the queries that pages list.
 * The client calls the API through the `HttpClient` that the entry module
 * provides: the service binding on the server, the `/api` proxy in the browser.
 */
import { LeveretApi } from "@leveret/contract/Api";
import {
  PasskeyLoginVerifyRequest,
  PasskeyRegisterVerifyRequest,
  SessionInfoResponse,
} from "@leveret/contract/Auth";
import { BadRequestError, NotFoundError, Unauthorized } from "@leveret/contract/Errors";
import { FitnessReportDocument, RunDetailDocument, RunListDocument } from "@leveret/contract/Runs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Query } from "effect/ui";

/** The typed client of `LeveretApi`. */
export class LeveretClient extends Context.Service<
  LeveretClient,
  HttpApiClient.ForApi<typeof LeveretApi>
>()("@leveret/web/LeveretClient") {
  static readonly layer = Layer.effect(LeveretClient, HttpApiClient.make(LeveretApi));
}

/** The API answered 401: the browser has no valid session. */
class SignedOut extends Schema.TaggedError<SignedOut>()("@leveret/web/SignedOut", {}) {}

/** The API did not answer, answered 5xx, or sent a body that did not decode. */
class ApiUnavailable extends Schema.TaggedError<ApiUnavailable>()(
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

/** The queries that show the session of the user. */
export const SessionTag = Query.Tag("leveret/session");

/** The queries that show runs, fitness or critical power. An import makes them stale. */
export const RunsTag = Query.Tag("leveret/runs");

/** The session of the browser, or `null` when the user is signed out. */
export class GetSession extends Query.Service<GetSession>()("leveret/GetSession", {
  success: Schema.NullOr(SessionInfoResponse),
  error: ApiUnavailable,
  staleTime: "1 minute",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        client.auth
          .session()
          .pipe(
            Effect.catch((error) =>
              Schema.is(Unauthorized)(error)
                ? Effect.succeed(null)
                : Effect.fail(new ApiUnavailable()),
            ),
          );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The arguments of a protected read. The API reads the user from the session,
 * so the fetchers ignore `userId`. It gives each user a separate cache entry:
 * a page never shows the data of the previous user of the browser.
 */
const UserArgs = { userId: Schema.String };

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
      return () => client.runs.list().pipe(Effect.mapError(readError));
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
      return ({ runId }) =>
        client.runs
          .detail({ params: { runId } })
          .pipe(
            Effect.mapError((error) =>
              Schema.is(NotFoundError)(error) ? new RunMissing({ runId }) : readError(error),
            ),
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
      return () => client.fitness.report().pipe(Effect.mapError(readError));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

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
  BadRequestError | Unauthorized | ApiUnavailable,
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
    return yield* new ApiUnavailable();
  });
