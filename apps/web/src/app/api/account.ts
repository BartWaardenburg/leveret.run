/** The session, account, passkey and export queries and helpers of Leveret. */
import { AccountDeletionStatus, AccountSessionsDocument } from "@leveret/contract/Account";
import { type ExportArchive, ExportArchivesDocument } from "@leveret/contract/AccountExport";
import {
  AccountPasskeysDocument,
  PasskeyLoginVerifyRequest,
  PasskeyRegisterVerifyRequest,
  SessionInfoResponse,
} from "@leveret/contract/Auth";
import { BadRequestError, TooManyRequestsError, Unauthorized } from "@leveret/contract/Errors";
import { McpTokensDocument } from "@leveret/contract/Mcp";
import * as Effect from "effect/Effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Query } from "effect/ui";
import { EndedInRender, PAGE_USER_PARAMETER } from "../pageUser.ts";
import { readMarker } from "../sessionMarker.ts";
import {
  AccountTag,
  ApiUnavailable,
  LeveretClient,
  PlanTag,
  ReadError,
  RoutesTag,
  RunsTag,
  ScheduleTag,
  SessionTag,
  ShoesTag,
  StretchesTag,
  UserArgs,
  userRead,
  withAnswerLimit,
  WorkoutsTag,
} from "./client.ts";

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
