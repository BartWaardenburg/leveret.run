import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { PAGE_USER_HEADER } from "./pageUser.ts";

/** The path prefix under which the browser reaches the API. */
export const API_PREFIX = "/api";

/** The request headers that the proxy passes to the API. Every other header stays behind. */
const FORWARDED_HEADERS: ReadonlyArray<string> = [
  "accept",
  "content-type",
  "cookie",
  "authorization",
  "if-none-match",
];

/** The methods that the proxy forwards. */
type ProxiedMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const PROXIED_METHODS: ReadonlyArray<ProxiedMethod> = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/**
 * The API paths whose answer holds the bearer token of a new session. The
 * browser uses the `HttpOnly` cookie of the answer, so the proxy removes the
 * token from the body: no script on the page can read it.
 */
const SESSION_TOKEN_PATHS: ReadonlyArray<string> = [
  "/auth/passkey/register/verify",
  "/auth/passkey/login/verify",
];

/** The answer of a session check did not decode as a JSON object. */
class SessionAnswerMalformed extends Schema.TaggedError<SessionAnswerMalformed>()(
  "@leveret/web/SessionAnswerMalformed",
  {},
) {}

/** A JSON object body. */
const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

/** The forwarded headers of a browser request. `accept` defaults to JSON. */
const forwardedHeaders = (
  headers: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const forwarded: Record<string, string> = { accept: "application/json" };
  for (const name of FORWARDED_HEADERS) {
    const value = headers[name];
    if (value !== undefined && value !== "") {
      forwarded[name] = value;
    }
  }
  return forwarded;
};

/**
 * Tells if a write (`POST`, `PUT`, `PATCH` or `DELETE`) comes from a page on
 * another origin. A browser sends `origin` on every write, and
 * `sec-fetch-site` when it supports fetch metadata. A request without both
 * headers is not from a browser page.
 */
const isCrossOrigin = (request: HttpServerRequest.HttpServerRequest): boolean => {
  if (request.headers["sec-fetch-site"] === "cross-site") {
    return true;
  }
  const origin = request.headers["origin"];
  return origin !== undefined && origin !== new URL(request.originalUrl).origin;
};

/**
 * The request to the API for one browser request: the same method, path,
 * query and body. A `GET` has no body. A write without a body, such as a
 * `DELETE`, reaches the API without a body and without a content type.
 */
const apiRequest = (
  request: HttpServerRequest.HttpServerRequest,
  method: ProxiedMethod,
): Effect.Effect<HttpClientRequest.HttpClientRequest, unknown> => {
  const headers = forwardedHeaders(request.headers);
  if (method === "GET") {
    return Effect.succeed(HttpClientRequest.get(request.url, { headers }));
  }
  return Effect.map(request.arrayBuffer, (body) =>
    body.byteLength === 0
      ? HttpClientRequest.make(method)(request.url, { headers })
      : HttpClientRequest.make(method)(request.url, { headers }).pipe(
          HttpClientRequest.bodyUint8Array(
            new Uint8Array(body),
            headers["content-type"] ?? "application/json",
          ),
        ),
  );
};

/** The answer of a session check without the `sessionToken` field. The cookies stay. */
const withoutSessionToken = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse, SessionAnswerMalformed> =>
  HttpClientResponse.schemaBodyJson(JsonObject)(response).pipe(
    Effect.flatMap((body) =>
      HttpServerResponse.json(Record.remove(body, "sessionToken"), {
        status: response.status,
        cookies: response.cookies,
      }),
    ),
    Effect.mapError(() => new SessionAnswerMalformed()),
  );

/** The browser answer for one API answer. */
const browserResponse = (
  path: string,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse, SessionAnswerMalformed> =>
  SESSION_TOKEN_PATHS.includes(path) && response.status >= 200 && response.status < 300
    ? withoutSessionToken(response)
    : Effect.succeed(HttpServerResponse.fromClientResponse(response));

/** The answer of `GET /auth/session` that the proxy reads. */
const SessionUser = Schema.Struct({ userId: Schema.String });

/**
 * Tells if a request comes from a page of another user than the user of the
 * session. All tabs of a browser share one session cookie, so a page can
 * outlive the session of its user. A request without `PAGE_USER_HEADER`
 * does not come from a page of the app.
 */
const isOtherUser = (
  client: HttpClient.HttpClient,
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<boolean, unknown> => {
  const pageUser = request.headers[PAGE_USER_HEADER];
  if (pageUser === undefined) {
    return Effect.succeed(false);
  }
  const cookie = request.headers["cookie"];
  return client
    .execute(
      HttpClientRequest.get("/auth/session", {
        headers: { accept: "application/json", ...(cookie === undefined ? {} : { cookie }) },
      }),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status === 401
          ? Effect.succeed(true)
          : Effect.map(
              HttpClientResponse.schemaBodyJson(SessionUser)(response),
              ({ userId }) => userId !== pageUser,
            ),
      ),
    );
};

/** The 401 answer of the contract for a request from a page of another user. */
const otherUserAnswer = HttpServerResponse.json(
  { _tag: "@leveret/contract/Unauthorized", message: "The session belongs to another user." },
  { status: 401 },
);

/** The path of a request URL without its query. */
const pathOf = (url: string): string => new URL(url, "http://proxy.invalid").pathname;

/**
 * Forwards the browser requests under `/api` to the API. The browser has no
 * service binding, so it calls the API through the web Worker. The route
 * keeps the path after the prefix, the query, the body of a write, and the
 * `accept`, `content-type`, `cookie`, `authorization` and `if-none-match`
 * headers, so a map tile answers 304 when the browser has it. The writes
 * are `POST`, `PUT`, `PATCH` and `DELETE`. The answer keeps its status, its
 * body and its `set-cookie` headers, except that a session check loses its
 * `sessionToken` field. A write from a page on another origin answers 403
 * and does not reach the API. A request from a page of another user than the
 * user of the session answers 401 and does not reach the API either. A
 * transport failure answers 502.
 */
export const apiProxy: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      const client = yield* HttpClient.HttpClient;
      const api = router.prefixed(API_PREFIX);
      yield* Effect.forEach(
        PROXIED_METHODS,
        (method) =>
          api.add(method, "/*", (request) =>
            method !== "GET" && isCrossOrigin(request)
              ? Effect.succeed(
                  HttpServerResponse.text("Cross-origin requests are refused.", { status: 403 }),
                )
              : Effect.flatMap(isOtherUser(client, request), (other) =>
                  other
                    ? otherUserAnswer
                    : apiRequest(request, method).pipe(
                        Effect.flatMap(client.execute),
                        Effect.flatMap((response) =>
                          browserResponse(pathOf(request.url), response),
                        ),
                      ),
                ).pipe(
                  Effect.orElseSucceed(() =>
                    HttpServerResponse.text("The API does not answer.", { status: 502 }),
                  ),
                ),
          ),
        { discard: true },
      );
    }),
  );
