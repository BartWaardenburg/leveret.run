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

/** Announces each API answer that says that the session of the browser ended. */
export class SessionEnd extends Context.Service<SessionEnd, PubSub.PubSub<void>>()(
  "@leveret/web/SessionEnd",
) {
  static readonly layer = Layer.effect(SessionEnd, PubSub.sliding<void>(1));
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

/** The `HttpClient` of the pages: it names the user of a request and announces a 401. */
export const pageClient =
  (ended: PubSub.PubSub<void>) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient =>
    client.pipe(
      HttpClient.mapRequestInputEffect(withPageUser),
      onSessionEnd(PubSub.publish(ended, undefined)),
    );
