import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import { API_PREFIX, apiProxy } from "./apiProxy.ts";
import { withPageHeaders } from "./pageHeaders.ts";
import { pages } from "./pages.ts";
import { EndedInRender, onSessionEnd } from "./pageUser.ts";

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

/** Runs the routes for the current request. */
const answerWith = (client: HttpClient.HttpClient) =>
  webRoutes.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    HttpRouter.toHttpEffect,
    Effect.flatten,
  );

/**
 * Renders a page. The session can end between the session check and a later
 * read of one render. The page then renders again without the session, so it
 * offers the sign-in and shows no action of a signed-in user.
 */
const answerPage = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const ended = yield* Ref.make(false);
    const page = yield* answerWith(onSessionEnd(Ref.set(ended, true))(client));
    return (yield* Ref.get(ended))
      ? yield* Effect.provideService(answerWith(client), EndedInRender, true)
      : page;
  });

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
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
    const api = requestApiClient(client, request.headers["cookie"]);
    return Str.startsWith(`${API_PREFIX}/`)(request.url)
      ? answerWith(api)
      : Effect.map(answerPage(api), withPageHeaders);
  });
