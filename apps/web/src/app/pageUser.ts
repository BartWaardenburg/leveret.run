/**
 * The user of a page and the session of the browser. Tabs share one session
 * cookie, so the session can end, or change to another user, while a page
 * stays open. Each read and write names the user of its page, and an answer of
 * 401 tells the App to read the session again.
 */
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { readMarker } from "./sessionMarker.ts";

/**
 * The header that names the user whose page sends a request. The `/api` proxy
 * refuses the request when the session belongs to another user.
 */
export const PAGE_USER_HEADER = "x-leveret-user";

/**
 * The query parameter that names the user of the page in a download link,
 * because the browser sends no header of the page with a link. The `/api`
 * proxy checks it as the header, and does not forward it.
 */
export const PAGE_USER_PARAMETER = "page-user";

/** The user of a page and the session marker of the browser at the click that started a write. */
export const Writer = Schema.Struct({
  userId: Schema.String,
  session: Schema.NullOr(Schema.String),
});

export type Writer = typeof Writer.Type;

/** The user of the page that runs the current effect, or `null` outside a page of a user. */
const PageUser = Context.Reference<string | null>("@leveret/web/PageUser", {
  defaultValue: () => null,
});

/** The writer of the write that runs, or `null` for a read. */
const PageWriter = Context.Reference<Writer | null>("@leveret/web/PageWriter", {
  defaultValue: () => null,
});

/** Tells if the browser still has the session in which a write started. */
export const isSameSession = ({ session }: Writer): boolean => readMarker() === session;

/** Runs the API requests of a write. Only `send` in `write.ts` uses it. */
export const asWriter =
  (writer: Writer) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.provideService(PageWriter, writer),
      Effect.provideService(PageUser, writer.userId),
    );

/** Runs the API reads of an effect in the name of the user of the page. */
export const asUser =
  (userId: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, PageUser, userId);

/** A command sent a write without `send`. This is a defect of the command. */
class WriteOutsideSend extends Schema.TaggedError<WriteOutsideSend>()(
  "@leveret/web/WriteOutsideSend",
  { url: Schema.String },
) {}

/**
 * What an API answer tells about the session of the browser: `refused` for a
 * 401, and else a read that succeeded. `path` is the path of the request.
 */
interface SessionReply {
  readonly path: string;
  readonly refused: boolean;
}

/** Announces each API answer that refuses a request for want of a session, and each read that succeeds. */
export class SessionReplies extends Context.Service<SessionReplies, PubSub.PubSub<SessionReply>>()(
  "@leveret/web/SessionReplies",
) {
  static readonly layer = Layer.effect(SessionReplies, PubSub.unbounded<SessionReply>());
}

/**
 * Tells if the session ended during the server render of a page. The API
 * accepted the session at the start of the render, and answered 401 to a
 * later read. `false` in the browser.
 */
export const EndedInRender = Context.Reference<boolean>("@leveret/web/EndedInRender", {
  defaultValue: () => false,
});

/**
 * The paths that open, read or close a session. They work without a session.
 * A passkey check (`/auth/passkey/check`) needs the session of its page.
 */
const SESSION_PATHS: ReadonlyArray<string> = [
  "/auth/passkey/register/",
  "/auth/passkey/login/",
  "/auth/session",
  "/auth/logout",
];

/** The reads that send a body. */
const BODY_READS: ReadonlyArray<string> = ["/workouts/today"];

const isRead = (request: HttpClientRequest.HttpClientRequest): boolean =>
  request.method === "GET" || Arr.some(BODY_READS, (path) => Str.endsWith(path)(request.url));

const needsSession = (request: HttpClientRequest.HttpClientRequest): boolean =>
  !Arr.some(SESSION_PATHS, (path) => Str.includes(path)(request.url));

/** The failure of a request whose session ended before the request started. */
const staleSession = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      description: "The session changed after the write started.",
    }),
  });

/**
 * Adds the user of the page to a request. A write outside `send` never leaves
 * the browser, and no request of a write leaves it after the session changed.
 */
const withPageUser = (
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpClientRequest.HttpClientRequest, HttpClientError.HttpClientError> =>
  Effect.gen(function* () {
    const userId = yield* PageUser;
    const writer = yield* PageWriter;
    if (!needsSession(request)) {
      return request;
    }
    if (writer === null && !isRead(request)) {
      return yield* Effect.die(new WriteOutsideSend({ url: request.url }));
    }
    if (writer !== null && !isSameSession(writer)) {
      return yield* staleSession(request);
    }
    return userId === null
      ? request
      : HttpClientRequest.setHeader(request, PAGE_USER_HEADER, userId);
  });

/** Runs `announce` for each answer that says that the session of the browser ended. */
export const onSessionEnd =
  (announce: Effect.Effect<unknown>) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient =>
    HttpClient.transform(client, (answer, request) =>
      Effect.tap(answer, (response) =>
        response.status === 401 && needsSession(request) ? announce : Effect.void,
      ),
    );

/** What an answer tells about the session, or `null` when it tells nothing. */
const sessionReply = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
): SessionReply | null => {
  if (!needsSession(request)) {
    return null;
  }
  const refused = status === 401;
  const read = request.method === "GET" && status < 300;
  return refused || read ? { path: request.url, refused } : null;
};

/** The `HttpClient` of the pages: it names the user of a request and announces what the answer tells. */
export const pageClient =
  (replies: PubSub.PubSub<SessionReply>) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient =>
    HttpClient.transform(
      HttpClient.mapRequestInputEffect(client, withPageUser),
      (answer, request) =>
        Effect.tap(answer, ({ status }) => {
          const reply = sessionReply(request, status);
          return reply === null ? Effect.void : PubSub.publish(replies, reply);
        }),
    );
