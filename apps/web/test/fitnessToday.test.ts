/** The fitness, the fatigue and the form of today, after days without a run. */
import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, prepareRoutes } from "./apiFake.ts";

/** Five days after the newest run of the fake, which is on 2026-10-15. */
const NOW = Date.parse("2026-10-20T09:00:00Z");

const appTest = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    apiRoutes(prepareRoutes).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

describe("the form five days after the last run", () => {
  layer(appTest("/runs"), { buildPerTest: true })("/runs", (it) => {
    it.effect("shows the form of today in the ribbon", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("region", { name: "Training telemetry" }))
          .toHaveText(/Form8$|Form8\D/u);
      }),
    );
  });

  layer(appTest("/fitness"), { buildPerTest: true })("/fitness", (it) => {
    it.effect("shows the same day in the readouts, the table and the chart", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const hero = (name: string) => HtmlLocator.role("group", { name });
        yield* play.expect(hero("Fitness")).toHaveText("Fitness37");
        yield* play.expect(hero("Fatigue")).toHaveText("Fatigue29");
        yield* play.expect(hero("Form")).toHaveText("Form8");
        const table = play.root.get(HtmlLocator.role("table", { name: /^Fitness, fatigue/u }));
        const rows = Arr.map(Locator.all(table, Locator.tag("tr")), (row) => Locator.textOf(row));
        expect(rows).toHaveLength(8);
        expect(rows[1]).toBe("2026-10-200.036.828.78.1");
        yield* play
          .expect(
            Locator.inside(
              HtmlLocator.role("region", { name: "Training load" }),
              Locator.text("TODAY"),
            ),
          )
          .toExist();
      }),
    );
  });
});
