import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Router } from "effect/ui";
import { BrowserRouter, HtmlHydrate } from "effect/ui/html";
import { API_PREFIX } from "./app/apiProxy.ts";
import { App } from "./app/App.ts";
import { decodeHydrationState } from "./app/hydrationState.ts";
import { AppRoute } from "./app/routes.ts";

/** The page has no element with the id that the server document gives it. */
class PageElementMissing extends Schema.TaggedError<PageElementMissing>()(
  "@leveret/web/PageElementMissing",
  { id: Schema.String },
) {}

const pageElement = (id: string): Effect.Effect<HTMLElement, PageElementMissing> =>
  Effect.fromNullishOr(document.getElementById(id)).pipe(
    Effect.mapError(() => new PageElementMissing({ id })),
  );

/** Calls the API through the proxy route of the web Worker on this origin. */
const apiClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.prependUrl(`${window.location.origin}${API_PREFIX}`)),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * Hydrates the server-rendered page: `App` adopts the nodes, the Models and
 * the query results of the server render. The entry provides only the
 * platform services: the Router, the `HttpClient` and the Atom registry,
 * which is ready before the App mounts.
 */
const hydration = Layer.unwrap(
  Effect.gen(function* () {
    const container = yield* pageElement("app");
    const state = yield* decodeHydrationState(document.getElementById("state")?.textContent);
    return HtmlHydrate.hydrate(App, Router.props(AppRoute), container, state);
  }),
).pipe(Layer.provide([BrowserRouter.layer({ routes: AppRoute }), apiClient, AtomRegistry.layer]));

Layer.launch(hydration).pipe(Effect.tapCause(Effect.logError), Effect.runFork);
