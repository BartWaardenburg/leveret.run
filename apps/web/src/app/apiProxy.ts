import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";

/** The path prefix under which the browser reaches the API. */
export const API_PREFIX = "/api";

/** The request headers that the proxy passes to the API. Every other header stays behind. */
const FORWARDED_HEADERS: ReadonlyArray<string> = [
  "accept",
  "content-type",
  "cookie",
  "authorization",
];

/** The methods that the proxy forwards. */
const PROXIED_METHODS: ReadonlyArray<"GET" | "POST"> = ["GET", "POST"];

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

/** The request to the API for one browser request: the same method, path, query and body. */
const apiRequest = (
  request: HttpServerRequest.HttpServerRequest,
  method: "GET" | "POST",
): Effect.Effect<HttpClientRequest.HttpClientRequest, unknown> => {
  const headers = forwardedHeaders(request.headers);
  if (method === "GET") {
    return Effect.succeed(HttpClientRequest.get(request.url, { headers }));
  }
  return Effect.map(request.arrayBuffer, (body) =>
    HttpClientRequest.post(request.url, { headers }).pipe(
      HttpClientRequest.bodyUint8Array(
        new Uint8Array(body),
        headers["content-type"] ?? "application/json",
      ),
    ),
  );
};

/**
 * Forwards the browser requests under `/api` to the API. The browser has no
 * service binding, so it calls the API through the web Worker. The route
 * keeps the path after the prefix, the query, the body of a `POST`, and the
 * `accept`, `content-type`, `cookie` and `authorization` headers. The answer
 * keeps its status, its body and its `set-cookie` headers. A transport
 * failure answers 502.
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
            apiRequest(request, method).pipe(
              Effect.flatMap(client.execute),
              Effect.map(HttpServerResponse.fromClientResponse),
              Effect.orElseSucceed(() =>
                HttpServerResponse.text("The API does not answer.", { status: 502 }),
              ),
            ),
          ),
        { discard: true },
      );
    }),
  );
