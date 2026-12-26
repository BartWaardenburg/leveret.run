/** The plan of a run in its review: the line under the title, the table and the pale route. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { RunSummary } from "@leveret/contract/Runs";
import type { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import { encodePolyline } from "@leveret/models/Route";
import { instantiate } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { runMapData } from "../src/app/map/mapData.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, gpsDetail, gpsRoutes, gpsRun, prepareRoutes } from "./apiFake.ts";
import { chartHost } from "./chartInput.ts";

const appTest = (api: ApiFake) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: `/runs/${gpsRun.id}` }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

/** A route beside the run, one hundredth of a degree to the east. */
const ROUTE_POINTS = [
  { lat: 52, lon: 5 },
  { lat: 52.004, lon: 5.01 },
  { lat: 52.009, lon: 5 },
];

const planned: PlannedForRun = {
  scheduledRunId: "plan-1",
  date: "2026-10-15",
  workout: Effect.runSync(Effect.orDie(instantiate("easy", {}))),
  totals: { seconds: 360, distanceM: 1200 },
  route: {
    id: "route_dike",
    name: "Dike loop",
    distanceM: 1200,
    polyline: encodePolyline(ROUTE_POINTS),
  },
};

const reviewOf = (plan: PlannedForRun | undefined, change: Partial<RunSummary> = {}) =>
  apiRoutes({
    ...prepareRoutes,
    ...gpsRoutes,
    [`/runs/${gpsRun.id}`]: {
      status: 200,
      body: {
        ...gpsDetail,
        run: { ...gpsRun, load: 12, ...change },
        ...(plan === undefined ? {} : { planned: plan }),
      },
    },
  });

const table = HtmlLocator.role("table", { name: "Planned and done table" });
const line = Locator.className("rr-rv-planned");
const paleRoute = Locator.attr("data-planned", "");
const open = HtmlPlay.make(App, Router.props(AppRoute));
const title = HtmlLocator.role("heading", { name: "Dike & tower" });

describe("the review of a planned run", () => {
  layer(appTest(reviewOf(planned)), { buildPerTest: true })("with a route", (it) => {
    it.effect("gives the card and its scrolling table different names", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(HtmlLocator.role("region", { name: "Planned and done" })).toHaveCount(1);
      }),
    );

    it.effect("compares the plan with the run and shows a dash for a missing value", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(line).toHaveText("PlannedEasy45 min easyDike loop");
        const cells = Arr.map(
          play.root.all(Locator.inside(table, Locator.tag("td"))),
          Locator.textOf,
        );
        expect(cells).toStrictEqual([
          "1.20",
          "1.00",
          "\u22120.20",
          "6:00",
          "5:00",
          "\u22121:00",
          "-",
          "12",
          "-",
        ]);
        yield* play.expect(paleRoute).toExist();
        yield* play
          .expect(HtmlLocator.role("group", { name: "Route legend" }))
          .toHaveText(/Planned/u);
      }),
    );
  });

  const estimated = reviewOf(
    { ...planned, totals: { ...planned.totals, load: 10 } },
    { loadBasis: "other-source" },
  );
  layer(appTest(estimated), { buildPerTest: true })("with an estimated load", (it) => {
    it.effect("marks the load of the run and the change", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table).toExist();
        const cells = Arr.map(
          play.root.all(Locator.inside(table, Locator.tag("td"))),
          Locator.textOf,
        );
        expect(Arr.drop(cells, 6)).toStrictEqual(["10", "estimated ~12", "estimated ~+2"]);
      }),
    );
  });

  const { route: _, ...withoutRoute } = planned;
  layer(appTest(reviewOf(withoutRoute)), { buildPerTest: true })("without a route", (it) => {
    it.effect("draws only the run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table).toExist();
        yield* play.expect(paleRoute).toBeAbsent();
      }),
    );
  });

  layer(appTest(reviewOf(undefined)), { buildPerTest: true })("without a plan", (it) => {
    it.effect("does not change", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(title).toExist();
        yield* play.expect(line).toBeAbsent();
        yield* play.expect(table).toBeAbsent();
        yield* play.expect(paleRoute).toBeAbsent();
      }),
    );
  });

  it("puts the planned route under the run on the map, and both fit", () => {
    const data = runMapData({ ...gpsDetail.columns, planned: ROUTE_POINTS }, [], null, "km");
    expect(Arr.map(data.lines, ({ role }) => role)).toStrictEqual(["planned", "line"]);
    expect(data.bounds?.[2]).toBeCloseTo(5.01);
  });
});
