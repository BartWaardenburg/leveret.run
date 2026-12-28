import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import { apiPathOf, handleApiProxy } from "./apiProxy.ts";
import { withPageHeaders } from "./pageHeaders.ts";
import { pages } from "./pages.ts";
import { EndedInRender, onSessionEnd } from "./pageUser.ts";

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

/** Runs the SSR page routes for the current request. */
const answerWith = (client: HttpClient.HttpClient) =>
  pages.pipe(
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

/** The well-known path for the Apple App Site Association file. */
const APPLE_APP_SITE_ASSOCIATION_PATH = "/.well-known/apple-app-site-association";

/** The iOS app bundle identifier bound to native passkey webcredentials. */
const APPLE_BUNDLE_ID = "run.leveret.app";

/** Returns the Apple App Site Association JSON when `teamId` is set, or 404 when empty. */
const appleAppSiteAssociation = (
  teamId: string,
  method: "GET" | "HEAD",
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const trimmed = Str.trim(teamId);
  if (trimmed === "") {
    return Effect.succeed(HttpServerResponse.empty({ status: 404 }));
  }
  if (method === "HEAD") {
    return Effect.succeed(
      HttpServerResponse.empty({
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=3600",
        },
      }),
    );
  }
  return HttpServerResponse.json(
    { webcredentials: { apps: [`${trimmed}.${APPLE_BUNDLE_ID}`] } },
    { status: 200, headers: { "cache-control": "public, max-age=3600" } },
  ).pipe(Effect.orDie);
};

/**
 * Answers one request of the web Worker. The routes call the API through
 * `client` with the `cookie` header of the request.
 */
export const handleWebRequest = (
  client: HttpClient.HttpClient,
  appleTeamId: string = "",
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError,
  HttpServerRequest.HttpServerRequest | Scope.Scope
> =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      new URL(Str.replace(/^[/\\]+/u, "/")(request.url), "http://web.invalid").pathname ===
        APPLE_APP_SITE_ASSOCIATION_PATH
    ) {
      return appleAppSiteAssociation(appleTeamId, request.method);
    }
    const api = requestApiClient(client, request.headers["cookie"]);
    const proxied = handleApiProxy(api, request);
    if (proxied !== null) {
      return proxied;
    }
    return apiPathOf(request.url) !== null
      ? answerWith(api)
      : Effect.map(answerPage(api), withPageHeaders);
  });
