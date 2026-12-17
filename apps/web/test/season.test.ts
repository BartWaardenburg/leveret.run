import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, session } from "./apiFake.ts";
import { routeDetail, routeRun, seasonRoutes } from "./seasonFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** The locator of the rows of the runs list. */
const RUN_ROW = Locator.className("rr-run-row");

/** The run of each row of the runs list, from the link of the row. */
const rowRunIds = (rows: ReadonlyArray<Locator.Node>): ReadonlyArray<string> =>
  Arr.map(rows, (row) => {
    const href = Locator.get(row, Locator.tag("a")).attrs?.["href"];
    return typeof href === "string" ? Str.replace("/runs/", "")(href) : "";
  });

/** A fitness report without a critical power and without load. */
const noFitness = {
  status: 200,
  body: { version: 1, latestCpWatts: null, series: [], cpHistory: [] },
};

/** The reps run of the season, recorded indoors: no GPS position. */
const indoorDetail = {
  ...routeDetail,
  columns: {
    ...routeDetail.columns,
    lat: Arr.map(routeDetail.columns.lat, () => null),
    lon: Arr.map(routeDetail.columns.lon, () => null),
  },
};

describe("the season on the test host", () => {
  layer(appTest("/", apiRoutes(seasonRoutes).layer), { buildPerTest: true })(
    "the runs list",
    (it) => {
      it.effect("groups the runs in week cards, newest week first", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("heading", { name: "Week 51 14 to 20 Dec", level: 2 }))
            .toExist();
          const weeks = play.root.all(HtmlLocator.role("heading", { level: 2 }));
          expect(
            Arr.filter(
              Arr.map(weeks, (week) => Locator.textOf(week)),
              Str.startsWith("Week"),
            ),
          ).toStrictEqual([
            "Week 51 14 to 20 Dec",
            "Week 50 7 to 13 Dec",
            "Week 49 30 Nov to 6 Dec",
          ]);
          expect(rowRunIds(play.root.all(RUN_ROW))).toHaveLength(11);
        }),
      );

      it.effect("filters the runs by search, family and PR only", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("heading", { name: "Week 51 14 to 20 Dec", level: 2 }))
            .toExist();
          yield* play.type(HtmlLocator.label("Search runs"), "long");
          expect(rowRunIds(play.root.all(RUN_ROW))).toStrictEqual(["run_s04", "run_s09"]);
          yield* play.type(HtmlLocator.label("Search runs"), "");
          yield* play.change(HtmlLocator.role("combobox", { name: "Family" }), "reps");
          expect(rowRunIds(play.root.all(RUN_ROW))).toStrictEqual(["run_s01", "run_s07"]);
          yield* play.change(HtmlLocator.role("combobox", { name: "Family" }), "all");
          yield* play.change(HtmlLocator.role("switch", { name: "PR only" }), { checked: true });
          expect(rowRunIds(play.root.all(RUN_ROW))).toStrictEqual(["run_s04", "run_s10"]);
          yield* play.type(HtmlLocator.label("Search runs"), "easy");
          yield* play.expect(Locator.text("No matching runs.")).toExist();
        }),
      );

      it.effect("shows CP, W′ and the sync state in the telemetry ribbon", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("region", { name: "Telemetry" }))
            .toHaveText(/CP301 W.*W′18\.0 kJ.*Runs11.*Synced.*Last run16 Dec 2026/u);
        }),
      );
    },
  );

  layer(appTest(`/runs/${routeRun.id}`, apiRoutes(seasonRoutes).layer), { buildPerTest: true })(
    "the review of a run with GPS",
    (it) => {
      it.effect("draws the route, the elevation and the steady section", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(Locator.attr("data-card", "route")).toExist();
          yield* play
            .expect(HtmlLocator.role("img", { name: /^Route: \d+\.\d{2} km$/u }))
            .toExist();
          yield* play.expect(HtmlLocator.role("img", { name: /^Elevation: / })).toExist();
          yield* play
            .expect(Locator.attr("data-steady"))
            .toHaveText(/^Work stepsDecoupling -?\d+\.\d%Efficiency \d+\.\d{2} W\/bpm$/u);
        }),
      );
    },
  );

  layer(
    appTest(
      `/runs/${routeRun.id}`,
      apiRoutes({
        ...seasonRoutes,
        [`/runs/${routeRun.id}`]: { status: 200, body: indoorDetail },
      }).layer,
    ),
    { buildPerTest: true },
  )("the review of a run without GPS", (it) => {
    it.effect("keeps the elevation and draws no route", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.attr("data-card", "elevation")).toExist();
        yield* play.expect(Locator.attr("data-card", "route")).toBeAbsent();
        yield* play.expect(HtmlLocator.role("img", { name: /^Route: / })).toBeAbsent();
      }),
    );
  });

  layer(appTest("/fitness", apiRoutes(seasonRoutes).layer), { buildPerTest: true })(
    "the fitness page",
    (it) => {
      it.effect("shows the best efforts and the type of each CP", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("group", { name: "Best 20 min" }))
            .toHaveText("20 min315W3 Dec 2026");
          yield* play
            .expect(HtmlLocator.role("group", { name: "Best 60 min" }))
            .toHaveText("60 min250W12 Dec 2026");
          const history = play.root.get(HtmlLocator.role("table", { name: "Critical power" }));
          const types = Arr.map(Locator.all(history, Locator.className("rr-type")), (badge) =>
            Locator.textOf(badge),
          );
          expect(Arr.filter(types, (type) => type === "Test")).toHaveLength(1);
          expect(types).toHaveLength(11);
        }),
      );
    },
  );

  layer(appTest("/fitness", apiRoutes({ ...seasonRoutes, "/fitness": noFitness }).layer), {
    buildPerTest: true,
  })("the fitness page before a CP fit", (it) => {
    it.effect("says that CP is not fitted and shows the efforts that the fit needs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Critical power not fitted yet" }))
          .toExist();
        yield* play
          .expect(HtmlLocator.role("group", { name: "Efforts in 90 days" }))
          .toHaveText(/3 min.*12 min.*20 min/u);
        yield* play
          .expect(HtmlLocator.role("region", { name: "Telemetry" }))
          .toHaveText(/CPNot fittedW′-/u);
      }),
    );
  });

  layer(
    appTest(
      "/",
      apiRoutes({
        "/auth/session": session,
        "/runs": { status: 200, body: { version: 1, runs: [] } },
        "/fitness": noFitness,
      }).layer,
    ),
    { buildPerTest: true },
  )("the runs list of a new account", (it) => {
    it.effect("shows the first steps instead of an empty table", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("heading", { name: "No runs yet" })).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "Import FIT files" })).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "Pair Watch" })).toExist();
        yield* play.expect(HtmlLocator.role("list", { name: "Getting started" })).toExist();
        yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toBeAbsent();
      }),
    );
  });
});
