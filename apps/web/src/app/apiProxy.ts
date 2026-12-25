import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerError from "effect/http/HttpServerError";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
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

const toProxiedMethod = (method: string): ProxiedMethod | null => {
  switch (method) {
    case "GET":
    case "HEAD":
      return "GET";
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
      return method;
    default:
      return null;
  }
};

/** Matches `/api` with optional duplicate leading slashes and case-insensitive prefix. */
const API_PATH_PATTERN = /^\/+api(?:$|([/?].*)$)/iu;

/** Strips the `/api` prefix from a request URL, or returns `null` for non-API paths. */
export const apiPathOf = (url: string): string | null => {
  const match = API_PATH_PATTERN.exec(url);
  if (match === null) {
    return null;
  }
  const rest = match[1];
  if (rest === undefined) {
    return "/";
  }
  return Str.startsWith("?")(rest) ? `/${rest}` : rest;
};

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
  apiPath: string,
  pageUser: string | null,
): Effect.Effect<HttpClientRequest.HttpClientRequest, HttpServerError.HttpServerError> => {
  const headers = forwardedHeaders(request.headers);
  if (pageUser !== null) {
    headers[PAGE_USER_HEADER] = pageUser;
  }
  const url = forwardedUrl(apiPath);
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

/** Printable ASCII without whitespace or control characters, valid as a header value. */
const VALID_PAGE_USER = /^[\x21-\x7e]+$/u;

type PageUserCheck =
  | { readonly _tag: "None" }
  | { readonly _tag: "User"; readonly userId: string }
  | { readonly _tag: "Conflict" };

/**
 * Extracts the single page user named by `PAGE_USER_HEADER` or
 * `PAGE_USER_PARAMETER`. Returns `Conflict` when a value is invalid or when
 * multiple values disagree, so the proxy refuses the request before calling
 * the API. When one user is named, the API checks it against the session.
 */
const resolvePageUser = (
  request: HttpServerRequest.HttpServerRequest,
  apiPath: string,
): PageUserCheck => {
  const header = request.headers[PAGE_USER_HEADER];
  const pageUsers = [
    ...(header === undefined ? [] : [header]),
    ...partsOf(apiPath).searchParams.getAll(PAGE_USER_PARAMETER),
  ];
  if (Arr.isArrayEmpty(pageUsers)) {
    return { _tag: "None" };
  }
  const [first] = pageUsers;
  if (
    first === undefined ||
    !VALID_PAGE_USER.test(first) ||
    Arr.some(pageUsers, (user) => user !== first)
  ) {
    return { _tag: "Conflict" };
  }
  return { _tag: "User", userId: first };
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
).pipe(Effect.orDie);

/**
 * Forwards the browser requests under `/api` to the API. The browser has no
 * service binding, so it calls the API through the web Worker. The proxy keeps
 * the path after the prefix, the query, the body of a write, and the
 * `FORWARDED_HEADERS`, so a map tile answers 304 when the browser has it. The
 * writes are `POST`, `PUT`, `PATCH` and `DELETE`. `HEAD` is served through
 * `GET`. The answer keeps its status, its body and its `set-cookie` headers,
 * except that a session check loses its `sessionToken` field. A write from a
 * page on another origin answers 403 and does not reach the API. A request
 * with conflicting or empty page-user values answers 401 before calling the
 * API; a single page user is forwarded in `PAGE_USER_HEADER` for the API to
 * check against the session. A body above `maxBodyBytes` answers 413. A
 * transport failure answers 502, and the log holds its cause. Returns `null`
 * when the request path or method is not handled by the proxy.
 */
export const handleApiProxy = (
  client: HttpClient.HttpClient,
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<HttpServerResponse.HttpServerResponse> | null => {
  const apiPath = apiPathOf(request.url);
  if (apiPath === null) {
    return null;
  }
  const method = toProxiedMethod(request.method);
  if (method === null) {
    return null;
  }
  if (method !== "GET" && isCrossOrigin(request)) {
    return Effect.succeed(
      HttpServerResponse.text("Cross-origin requests are refused.", { status: 403 }),
    );
  }
  const pageUser = resolvePageUser(request, apiPath);
  if (pageUser._tag === "Conflict") {
    return otherUserAnswer;
  }
  return apiRequest(
    request,
    method,
    apiPath,
    pageUser._tag === "User" ? pageUser.userId : null,
  ).pipe(
    Effect.flatMap(client.execute),
    Effect.flatMap((response) => browserResponse(apiPath, response)),
    Effect.catchIf(isBodyTooLarge, () =>
      Effect.succeed(HttpServerResponse.text("The request is too large.", { status: 413 })),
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
  );
};
