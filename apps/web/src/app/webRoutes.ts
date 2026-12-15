import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { apiProxy } from "./apiProxy.ts";
import { pages } from "./pages.ts";

/**
 * The routes of the web Worker: the API proxy under `/api` and the pages on
 * every other path. The router prefers the more specific `/api/*` route.
 */
const webRoutes: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  Layer.mergeAll(apiProxy, pages);

/**
 * The API client of one browser request. It sends the `cookie` header of
 * that request, so the server render of a signed-in user shows the data of
 * that user.
 */
const requestApiClient = (
  client: HttpClient.HttpClient,
  cookie: string | undefined,
): HttpClient.HttpClient =>
  cookie === undefined || cookie === ""
    ? client
    : HttpClient.mapRequest(client, HttpClientRequest.setHeader("cookie", cookie));

/**
 * Answers one request of the web Worker. The routes call the API through
 * `client` with the `cookie` header of the request.
 */
export const handleWebRequest = (
  client: HttpClient.HttpClient,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError,
  HttpServerRequest.HttpServerRequest | Scope.Scope
> =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    webRoutes.pipe(
      Layer.provide(
        Layer.succeed(HttpClient.HttpClient, requestApiClient(client, request.headers["cookie"])),
      ),
      HttpRouter.toHttpEffect,
      Effect.flatten,
    ),
  );
