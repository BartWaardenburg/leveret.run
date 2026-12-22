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
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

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

/** The user of the page that runs the current effect, or `null` outside a page of a user. */
const PageUser = Context.Reference<string | null>("@leveret/web/PageUser", {
  defaultValue: () => null,
});

/** Runs the API requests of an effect in the name of the user of the page. */
export const asUser =
  (userId: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, PageUser, userId);

/** A command sent a write without `asUser`. This is a defect of the command. */
class WriteWithoutUser extends Schema.TaggedError<WriteWithoutUser>()(
  "@leveret/web/WriteWithoutUser",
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

/** The paths that open, read or close a session. They work without a session. */
const SESSION_PATHS: ReadonlyArray<string> = ["/auth/passkey/", "/auth/session", "/auth/logout"];

const needsSession = (request: HttpClientRequest.HttpClientRequest): boolean =>
  !Arr.some(SESSION_PATHS, (path) => Str.includes(path)(request.url));

/** Adds the user of the page to a request. A write without a user never leaves the browser. */
const withPageUser = (
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpClientRequest.HttpClientRequest> =>
  needsSession(request)
    ? Effect.flatMap(PageUser, (userId) => {
        if (userId !== null) {
          return Effect.succeed(HttpClientRequest.setHeader(request, PAGE_USER_HEADER, userId));
        }
        return request.method === "GET"
          ? Effect.succeed(request)
          : Effect.die(new WriteWithoutUser({ url: request.url }));
      })
    : Effect.succeed(request);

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
