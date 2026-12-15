// @vitest-environment happy-dom
import { assert, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Router } from "effect/ui";
import { ssr } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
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
