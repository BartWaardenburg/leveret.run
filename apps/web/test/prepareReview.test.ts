import type { PersonalStretch, StretchAttempt } from "@leveret/contract/Stretches";
import { expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, prepareRoutes } from "./apiFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** One attempt on the dike climb. */
const attempt = (
  id: string,
  date: string,
  elapsedSeconds: number,
  averagePowerW: number,
  averageHeartRateBpm: number,
): StretchAttempt => ({
  id,
  stretchId: "stretch_dike",
  runId: "run_a",
  date,
  elapsedSeconds,
  averagePowerW,
  averageHeartRateBpm,
  efficiencyWPerBpm: averagePowerW / averageHeartRateBpm,
});

/**
 * A stretch on the River loop with an all-time best of 3:10 in January,
 * outside the 90-day window, and two later attempts. The last attempt
 * has less power and a much lower heart rate, so its W/bpm rises.
 */
const dikeClimb: PersonalStretch = {
  id: "stretch_dike",
  name: "Dike climb",
  routeId: "route_river",
  distanceM: 900,
  elevationGainM: 20,
  avgGradePct: 2.2,
  attempts: [
    attempt("dike_old", "2026-01-10", 190, 300, 180),
    attempt("dike_mid", "2026-10-01", 210, 300, 180),
    attempt("dike_new", "2026-10-20", 215, 270, 135),
  ],
  changeSeq: 7,
};

const api = apiRoutes({
  ...prepareRoutes,
  "/stretches": { status: 200, body: { version: 1, stretches: [dikeClimb] } },
});

/** The current value of the input that `locator` finds. */
const valueOf = <Model, Msg, Events, Props>(
  play: HtmlPlay.HtmlPlay<Model, Msg, Events, Props>,
  locator: Locator.Locator,
): unknown => play.root.get(locator).props?.["value"];

layer(appTest("/prepare", api.layer), { buildPerTest: true })("the prepare page", (it) => {
  it.effect("makes no claim about watts at the same heart rate", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      yield* play
        .expect(HtmlLocator.role("img", { name: "Efficiency of the last 2 attempts in W per bpm" }))
        .toExist();
      yield* play.expect(Locator.text("More watts", { exact: false })).toBeAbsent();
    }),
  );

  it.effect("keeps every attempt and the all-time best of a stretch", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      const card = HtmlLocator.role("article", { name: "Dike climb" });
      const table = HtmlLocator.role("table", { name: "Dike climb attempts" });
      yield* play.expect(Locator.inside(table, Locator.text("10 Jan"))).toExist();
      yield* play.expect(Locator.inside(card, Locator.text("3:10", { exact: true }))).toExist();
    }),
  );

  it.effect("names a unit in the column head only, and the average outside the chart", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      const table = HtmlLocator.role("table", { name: "Dike climb attempts" });
      const texts = (tag: string) =>
        Arr.map(play.root.all(Locator.inside(table, Locator.tag(tag))), Locator.textOf);
      expect(texts("th")).toContain("Vs 90-day avg s");
      expect(Arr.filter(texts("td"), (text) => /\d s$/u.test(text))).toStrictEqual([]);
      const chart = HtmlLocator.role("img", { name: /^Efficiency of the last/u });
      expect(Locator.textOf(play.root.get(chart))).not.toContain("avg");
      yield* play.expect(Locator.className("rr-prep-eff-avg")).toHaveText(/^90-day avg \d\.\d\d$/u);
    }),
  );

  it.effect("draws the route of a stretch next to its efficiency chart", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      const card = HtmlLocator.role("article", { name: "Dike climb" });
      yield* play
        .expect(Locator.inside(card, HtmlLocator.role("img", { name: "River loop map" })))
        .toExist();
    }),
  );

  it.effect("keeps a typed value until the runner commits it with Enter", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
      const minutes = HtmlLocator.label("Work (min)");
      yield* play.type(minutes, "6");
      yield* play.change(HtmlLocator.label("Repeats"), "3");
      expect(valueOf(play, minutes)).toBe("6");
      yield* play.keydown(minutes, "Enter");
      yield* play.expect(Locator.text("24:00 in the block", { exact: true })).toExist();
    }),
  );

  it.effect("keeps the width of the work band when an edge passes the other one", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
      const low = HtmlLocator.label("Work (% CP)");
      const high = HtmlLocator.label("Work up to (% CP)");
      yield* play.expect(low).toHaveAttributes({ min: "10", max: "500" });
      yield* play.expect(high).toHaveAttributes({ min: "10", max: "500" });
      yield* play.change(low, "150");
      expect([valueOf(play, low), valueOf(play, high)]).toStrictEqual(["150", "154"]);
      yield* play.change(high, "50");
      expect([valueOf(play, low), valueOf(play, high)]).toStrictEqual(["46", "50"]);
    }),
  );

  it.effect("stretches the W' chart to its box and never draws a balance under zero", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
      yield* play.change(HtmlLocator.label("Work (% CP)"), "140");
      yield* play
        .expect(HtmlLocator.role("img", { name: /^W' balance over the workout: floor / }))
        .toHaveAttribute("preserveAspectRatio", "none");
      const chart = HtmlLocator.role("region", { name: "W' balance chart" });
      yield* play
        .expect(Locator.inside(chart, Locator.text("Floor 0% after ", { exact: false })))
        .toExist();
    }),
  );

  it.effect("draws the W' balance of the stress case with its watts", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
      yield* play.expect(Locator.text("Stress case", { exact: true })).toExist();
      yield* play.expect(Locator.text("W per rep, 20 W over the band", { exact: false })).toExist();
    }),
  );

  it.effect("imports a route through the drop zone and draws only the surface breakdown", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.expect(HtmlLocator.label("Drop .gpx file or browse")).toExist();
      yield* play.expect(HtmlLocator.label("Import GPX")).toBeAbsent();
      yield* play.expect(Locator.text("Surface", { exact: true })).toExist();
      yield* play.expect(Locator.text("Waytype", { exact: true })).toBeAbsent();
    }),
  );
});
