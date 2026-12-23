/** The race mark of a run in the runs list and in the head of its review. */
import { expect, layer } from "@effect/vitest";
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
import { apiRoutes, prepareRoutes, runDetail, sampleRun } from "./apiFake.ts";

const race = { ...sampleRun, isRace: true };
const other = { ...sampleRun, id: "run-other", isRace: false };
const api = apiRoutes({
  ...prepareRoutes,
  "/runs": { status: 200, body: { version: 1, runs: [race, other] } },
  [`/runs/${race.id}`]: { status: 200, body: { ...runDetail, run: race } },
  [`/runs/${other.id}`]: { status: 200, body: { ...runDetail, run: other } },
});

const badge = Locator.attr("data-race", "true");

for (const [name, url, inside, count] of [
  ["marks only the race in the runs list", "/runs", "rr-run-row", 1],
  ["marks a race in the head of its review", `/runs/${race.id}`, "rr-rv-meta", 1],
  ["has no mark in the review of another run", `/runs/${other.id}`, "rr-rv-meta", 0],
] as const) {
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services)((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const part = Locator.className(inside);
        yield* play.expect(HtmlLocator.role("heading", { level: 1 })).toExist();
        yield* TestClock.adjust("1 second");
        expect(play.root.all(part).length).toBeGreaterThan(0);
        const marks = play.root.all(Locator.inside(part, badge));
        expect(marks).toHaveLength(count);
      }),
    );
  });
}
