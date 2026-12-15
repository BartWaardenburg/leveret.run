import { assert, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiAnswers, apiFake } from "./apiFake.ts";

/** What the entry module provides: the Router at `/` and the API client. */
const appTest = (api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url: "/" }), api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

layer(appTest(apiFake(200, { status: "ok" })), { buildPerTest: true })("the home page", (it) => {
  it.effect("shows the name and the health of the API", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      assert.strictEqual(play.root.head().title, "Leveret");
      yield* play.expect(HtmlLocator.role("heading", { name: "Leveret" })).toExist();
      yield* play.expect(HtmlLocator.role("status")).toHaveText("API: ok");
    }),
  );
});

layer(appTest(apiFake(503, {})), { buildPerTest: true })("the home page without the API", (it) => {
  it.effect("says that the API does not answer", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.expect(Locator.text("The API does not answer.")).toExist();
    }),
  );
});

const recovering = apiAnswers({ status: 503, body: {} }, { status: 200, body: { status: "ok" } });

layer(appTest(recovering.layer), { buildPerTest: true })(
  "the home page when the API comes back",
  (it) => {
    it.effect("checks the API again when the user asks", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("The API does not answer.");
        yield* play.click(HtmlLocator.role("button", { name: "Check again" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("API: ok");
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        assert.deepStrictEqual(recovering.requests, [
          "http://api.test/health",
          "http://api.test/health",
        ]);
      }),
    );
  },
);
