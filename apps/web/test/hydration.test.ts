// @vitest-environment happy-dom
import { assert, describe, it as vitestIt, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Router } from "effect/ui";
import { HtmlHydrate, HtmlServer } from "effect/ui/html";
import { ssr } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { decodeHydrationState } from "../src/app/hydrationState.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiAnswers } from "./apiFake.ts";

const api = apiAnswers({ status: 200, body: { status: "ok" } });

/** What both entry modules provide: the Router at `/` and the API client. */
const hydrationTest = Layer.mergeAll(Router.memory({ routes: AppRoute, url: "/" }), api.layer).pipe(
  Layer.provideMerge(TestHost.layer()),
);

layer(hydrationTest, { buildPerTest: true })("the hydration of the home page", (it) => {
  it.effect("adopts the server render and reacts to a click in the browser", () =>
    Effect.gen(function* () {
      // `ssr` fails when the client does not adopt the server's nodes, Models and query results.
      const page = yield* ssr(App, Router.props(AppRoute));
      assert.include(page.html, "API: ok");
      assert.include(page.adopted, "/App");
      // The server fetched the health once. The client adopted that result and did not fetch it.
      assert.deepStrictEqual(api.requests, ["http://api.test/health"]);
      assert.deepStrictEqual(page.root.fetches(), []);

      const button = page.container.querySelector("button");
      assert.isNotNull(button);
      button?.click();
      yield* TestHost.settle;

      assert.deepStrictEqual(api.requests, ["http://api.test/health", "http://api.test/health"]);
      assert.include(page.container.textContent, "API: ok");
    }).pipe(Effect.scoped),
  );
});

describe("hydration state recovery", () => {
  const verifyRecovery = (rawState: string | null) =>
    Effect.gen(function* () {
      const localApi = apiAnswers({ status: 200, body: { status: "ok" } });
      const platform = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/" }),
        localApi.layer,
      );
      const rendered = yield* HtmlServer.renderToHtml(App, Router.props(AppRoute)).pipe(
        Effect.provide(platform),
      );
      const state = yield* decodeHydrationState(rawState);
      assert.deepStrictEqual(state, {});

      const container = document.createElement("div");
      container.innerHTML = rendered.html;
      yield* Layer.build(
        HtmlHydrate.hydrate(App, Router.props(AppRoute), container, state).pipe(
          Layer.provide(platform),
        ),
      );
      yield* Effect.sleep("25 millis");

      const beforeClick = localApi.requests.length;
      const button = container.querySelector("button");
      assert.isNotNull(button);
      button?.click();
      yield* Effect.sleep("25 millis");

      assert.isAbove(localApi.requests.length, beforeClick);
      assert.include(container.textContent, "API: ok");
    }).pipe(Effect.scoped);

  vitestIt.live("recovers and keeps the button interactive when hydration state is missing", () =>
    verifyRecovery(null),
  );

  vitestIt.live("recovers and keeps the button interactive when hydration state is malformed", () =>
    verifyRecovery("{"),
  );
});
