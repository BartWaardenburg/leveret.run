import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";
import * as Str from "effect/String";

/** The path prefix under which the browser reaches the API. */
export const API_PREFIX = "/api";

/**
 * Forwards the read requests of the browser under `/api` to the API. The
 * browser has no service binding, so it calls the API through the web
 * Worker. The route keeps the path after the prefix, the query, and the
 * `accept` header. A transport failure answers 502.
 */
export const apiProxy: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      const client = yield* HttpClient.HttpClient;
      yield* router.add("GET", `${API_PREFIX}/*`, (request) =>
        client
          .execute(
            HttpClientRequest.get(Str.slice(API_PREFIX.length)(request.url), {
              headers: { accept: request.headers["accept"] ?? "application/json" },
            }),
          )
          .pipe(
            Effect.map(HttpServerResponse.fromClientResponse),
            Effect.orElseSucceed(() =>
              HttpServerResponse.text("The API does not answer.", { status: 502 }),
            ),
          ),
      );
    }),
  );
