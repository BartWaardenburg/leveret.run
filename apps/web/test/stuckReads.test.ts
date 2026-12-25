/** Reads of pages that get no answer from the API. */
import { describe, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, pending, prepareRoutes, sampleRun } from "./apiFake.ts";

const NO_ANSWER = "Leveret does not answer.";
const noTime = TestClock.adjust("30 seconds");

const services = (url: string, api: ApiFake) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api.layer).pipe(
    Layer.provideMerge(TestHost.layer()),
  );
const open = HtmlPlay.make(App, Router.props(AppRoute));

describe("a settings read without an answer", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /settings": pending,
  });

  layer(services("/settings", api), { buildPerTest: true })((it) => {
    it.effect("shows the offline banner after the answer limit", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* noTime;
        yield* play.expect(Locator.text(NO_ANSWER)).toExist();
      }),
    );
  });
});

describe("a shoe list read without an answer", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "/shoes": pending,
  });
  const shoes = HtmlLocator.role("region", { name: "Shoes" });

  layer(services("/settings", api), { buildPerTest: true })((it) => {
    it.effect("shows the offline banner after the answer limit", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* noTime;
        yield* play.expect(Locator.inside(shoes, Locator.text(NO_ANSWER))).toExist();
      }),
    );
  });
});

describe("a run detail read without an answer", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    [`/runs/${sampleRun.id}`]: pending,
  });

  layer(services(`/runs/${sampleRun.id}`, api), { buildPerTest: true })((it) => {
    it.effect("waits longer than the standard limit, then shows the offline banner", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* TestClock.adjust("30 seconds");
        yield* play.expect(Locator.text(NO_ANSWER)).toBeAbsent();
        yield* TestClock.adjust("30 seconds");
        yield* play.expect(Locator.text(NO_ANSWER)).toExist();
      }),
    );
  });
});
