import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { canonicalApiPath, maxBodyBytes } from "@leveret/contract/BodyLimit";
import { PAGE_USER_HEADER, PAGE_USER_PARAMETER } from "./pageUser.ts";

/** The path prefix under which the browser reaches the API. */
export const API_PREFIX = "/api";

/**
 * The request headers that the proxy passes to the API. Every other header
 * stays behind. Cloudflare writes `cf-connecting-ip`, and the API counts the
 * limits of an address with it. Without it, all browsers share one limit.
 */
const FORWARDED_HEADERS: ReadonlyArray<string> = [
  "accept",
  "content-type",
  "cookie",
  "authorization",
  "if-none-match",
  "cf-connecting-ip",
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

/** The parts of a request URL, which has no origin. Leading slashes collapse so `//host` stays a path. */
const partsOf = (url: string): URL =>
  new URL(Str.replace(/^[/\\]+/u, "/")(url), "http://proxy.invalid");

/** The path and the query for the API, without the user of the page. */
const forwardedUrl = (url: string): string => {
  const { pathname, searchParams } = partsOf(url);
  if (!searchParams.has(PAGE_USER_PARAMETER)) {
    return url;
  }
  searchParams.delete(PAGE_USER_PARAMETER);
  return searchParams.size === 0 ? pathname : `${pathname}?${searchParams.toString()}`;
};

/**
 * The request to the API for one browser request: the same method, path,
 * query and body, without `PAGE_USER_PARAMETER`. A `GET` has no body. A write without a body, such as a
 * `DELETE`, reaches the API without a body and without a content type.
 */
const apiRequest = (
  request: HttpServerRequest.HttpServerRequest,
  method: ProxiedMethod,
): Effect.Effect<HttpClientRequest.HttpClientRequest, unknown> => {
  const headers = forwardedHeaders(request.headers);
  const url = forwardedUrl(request.url);
  if (method === "GET") {
    return Effect.succeed(HttpClientRequest.get(url, { headers }));
  }
  const bytes = Effect.provideService(
    request.arrayBuffer,
    HttpIncomingMessage.MaxBodySize,
    ByteSize.fromInputUnsafe(maxBodyBytes(url)),
  );
  return Effect.map(bytes, (body) =>
    body.byteLength === 0
      ? HttpClientRequest.make(method)(url, { headers })
      : HttpClientRequest.make(method)(url, { headers }).pipe(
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
  url: string,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse, SessionAnswerMalformed> =>
  Option.match(canonicalApiPath(url), {
    onNone: () => false,
    onSome: (path) => SESSION_TOKEN_PATHS.includes(path),
  }) &&
  response.status >= 200 &&
  response.status < 300
    ? withoutSessionToken(response)
    : Effect.succeed(HttpServerResponse.fromClientResponse(response));

/** The answer of `GET /auth/session` that the proxy reads. */
const SessionUser = Schema.Struct({ userId: Schema.String });

/**
 * Tells if a request comes from a page of another user than the user of the
 * session. All tabs of a browser share one session cookie, so a page can
 * outlive the session of its user. A read or a write names the user of its
 * page in `PAGE_USER_HEADER`, and a download link in `PAGE_USER_PARAMETER`. A
 * request without both does not come from a page of the app.
 */
const isOtherUser = (
  client: HttpClient.HttpClient,
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<boolean, unknown> => {
  const header = request.headers[PAGE_USER_HEADER];
  const pageUsers = [
    ...(header === undefined ? [] : [header]),
    ...partsOf(request.url).searchParams.getAll(PAGE_USER_PARAMETER),
  ];
  if (Arr.isArrayEmpty(pageUsers)) {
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
          : Effect.map(HttpClientResponse.schemaBodyJson(SessionUser)(response), ({ userId }) =>
              Arr.some(pageUsers, (pageUser) => pageUser !== userId),
            ),
      ),
    );
};

/**
 * The text of a transport failure for the log. Only a request without an
 * answer names its cause: another cause can quote the body of an answer.
 */
const failureText = (error: unknown): string => {
  if (!HttpClientError.isHttpClientError(error)) {
    return Predicate.hasProperty(error, "_tag") ? String(error._tag) : "Unknown error";
  }
  const { reason } = error;
  return reason._tag === "TransportError" && Predicate.isError(reason.cause)
    ? `${reason._tag}: ${reason.cause.message}`
    : reason._tag;
};

/** Tells if a request failed because its body is above `maxBodyBytes`. */
const isBodyTooLarge = (error: unknown): boolean =>
  HttpServerError.isHttpServerError(error) &&
  error.reason._tag === "RequestParseError" &&
  error.reason.reason === "BodyTooLarge";

/** The 401 answer of the contract for a request from a page of another user. */
const otherUserAnswer = HttpServerResponse.json(
  { _tag: "@leveret/contract/Unauthorized", message: "The session belongs to another user." },
  { status: 401 },
);

/**
 * Forwards the browser requests under `/api` to the API. The browser has no
 * service binding, so it calls the API through the web Worker. The route
 * keeps the path after the prefix, the query, the body of a write, and the
 * `FORWARDED_HEADERS`, so a map tile answers 304 when the browser has it. The
 * writes are `POST`, `PUT`, `PATCH` and `DELETE`. The answer keeps its status, its
 * body and its `set-cookie` headers, except that a session check loses its
 * `sessionToken` field. A write from a page on another origin answers 403
 * and does not reach the API. A request from a page of another user than the
 * user of the session answers 401 and does not reach the API either. A
 * body above `maxBodyBytes` answers 413. A transport failure answers 502, and
 * the log holds its cause.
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
                        Effect.flatMap((response) => browserResponse(request.url, response)),
                      ),
                ).pipe(
                  Effect.catchIf(isBodyTooLarge, () =>
                    Effect.succeed(
                      HttpServerResponse.text("The request is too large.", { status: 413 }),
                    ),
                  ),
                  Effect.catch((error) =>
                    Effect.as(
                      Effect.logError("The API gives no answer", {
                        method,
                        cause: failureText(error),
                      }),
                      HttpServerResponse.text("Leveret does not answer.", { status: 502 }),
                    ),
                  ),
                ),
          ),
        { discard: true },
      );
    }),
  );
