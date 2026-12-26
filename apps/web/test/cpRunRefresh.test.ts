/** The run list after a change of the critical power, which gives the runs of today a new load. */
import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, prepareRoutes, sampleRun, sampleSettings, sent } from "./apiFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const openPage = HtmlPlay.make(App, Router.props(AppRoute));
type PagePlay = Effect.Success<typeof openPage>;

const manual = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 281 };

/** An API that gives the run a load of 61 in place of 50 after a stored settings change. */
const cpServer = () => {
  const stored = { cp: false };
  const settings = () => ({
    status: 200,
    body: {
      version: 1,
      settings: stored.cp ? { ...manual, manualCpWatts: 288, changeSeq: 7 } : manual,
    },
  });
  return apiRoutes({
    ...prepareRoutes,
    "GET /runs": () => ({
      status: 200,
      body: { version: 1, runs: [{ ...sampleRun, load: stored.cp ? 61 : 50 }] },
    }),
    "GET /settings": settings,
    "PATCH /settings": () => {
      stored.cp = true;
      return settings();
    },
  });
};

const forms = [
  {
    name: "the CP update card of the plan",
    url: "/plan",
    save: (play: PagePlay) =>
      Effect.gen(function* () {
        yield* play.click(button("Accept 288 W"));
        yield* play
          .expect(Locator.className("rr-cp-update-status"))
          .toHaveText("Manual CP set to 288 W.");
      }),
  },
  {
    name: "the manual CP of the settings",
    url: "/settings",
    save: (play: PagePlay) =>
      Effect.gen(function* () {
        yield* play.type(HtmlLocator.label("Manual CP (W)"), "288");
        yield* play.submit(HtmlLocator.role("form", { name: "Manual CP" }));
      }),
  },
  {
    name: "the CP mode of the settings",
    url: "/settings",
    save: (play: PagePlay) => play.click(button("Auto-fit from CP")),
  },
];

for (const { name, save, url } of forms) {
  const api = cpServer();
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(TestHost.layer()));
  const reads = () => Arr.filter(sent(api, "GET"), (one) => Str.endsWith("/runs")(one.url)).length;

  describe(name, () => {
    layer(services, { buildPerTest: true })((it) => {
      it.effect("shows the new load in the run list", () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          const router = yield* Router.Router;
          yield* TestHost.settle;
          expect(reads()).toBe(1);
          yield* save(play);
          yield* TestHost.settle;
          expect(sent(api, "PATCH")).toHaveLength(1);
          yield* router.navigate(AppRoute.Runs.href());
          yield* TestHost.settle;
          yield* play
            .expect(Locator.inside(Locator.className("rr-cell-load"), Locator.text("61")))
            .toExist();
          expect(reads()).toBe(2);
        }),
      );
    });
  });
}
