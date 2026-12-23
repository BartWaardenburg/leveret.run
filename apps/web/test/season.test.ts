import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, sampleSettings, session } from "./apiFake.ts";
import { routeDetail, routeRun, seasonRoutes } from "./seasonFake.ts";

/** A failed read of the API. */
const serverError = { status: 500, body: { _tag: "InternalError", message: "Store offline." } };

/** The season fitness report without a Leveret CP: only the Stryd CP of each run. */
const strydOnlyFitness = {
  status: 200,
  body: {
    ...seasonRoutes["/fitness"].body,
    latestCpWatts: null,
    cpHistory: Arr.map(seasonRoutes["/fitness"].body.cpHistory, (entry) => ({
      ...entry,
      leveretCpWatts: null,
      strydCpWatts: 296,
    })),
  },
};

/** The text of each type badge of a CP history table. */
const cpTypes = (table: Locator.Node): ReadonlyArray<string> =>
  Arr.map(Locator.all(table, Locator.className("rr-fit-type")), (badge) => Locator.textOf(badge));

/** The locator of the CP history table. */
const CP_TABLE = HtmlLocator.role("table", { name: "Critical power" });

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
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
          yield* play.click(HtmlLocator.role("button", { name: "Reps" }));
          yield* play
            .expect(HtmlLocator.role("button", { name: "Reps" }))
            .toHaveAttribute("aria-pressed", "true");
          expect(rowRunIds(play.root.all(RUN_ROW))).toStrictEqual(["run_s01", "run_s07"]);
          yield* play.click(HtmlLocator.role("button", { name: "All" }));
          yield* play.change(HtmlLocator.role("switch", { name: "PR only" }), { checked: true });
          expect(rowRunIds(play.root.all(RUN_ROW))).toStrictEqual(["run_s04", "run_s10"]);
          yield* play.type(HtmlLocator.label("Search runs"), "easy");
          yield* play.expect(Locator.text("No matching runs.")).toExist();
        }),
      );

      it.effect("lets assistive technology read the stats of a row on a narrow screen", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("heading", { name: "Week 51 14 to 20 Dec", level: 2 }))
            .toExist();
          const stats = play.root.all(Locator.className("rr-run-stats"));
          expect(stats).toHaveLength(11);
          for (const group of stats) {
            expect(group.attrs?.["aria-hidden"]).toBeUndefined();
            expect(Locator.textOf(group)).toMatch(
              /^Distance [\d.]+kmTime [\d:]+Pace [\d:]+\/kmPower \d+WHeart rate \d+bpm$/u,
            );
          }
        }),
      );

      it.effect("shows the week, CP, form and the sync state in the telemetry ribbon", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("region", { name: "Training telemetry" }))
            .toHaveText(
              /^Last 7 days[\d.]+ kmTime\S+CP301 WRuns\d+Load\d+Form\u2212?\d+Last run16 Dec 2026$/u,
            );
          yield* play.expect(HtmlLocator.role("img", { name: "Synced" })).toExist();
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
          // The profile keeps the Paper stroke colour, so its label names the low, the high and the gain.
          yield* play
            .expect(
              HtmlLocator.role("img", {
                name: /^Elevation: \d+ to \d+ m over [\d.]+ km, gain \d+ m$/u,
              }),
            )
            .toExist();
          yield* play.expect(Locator.attr("data-elevation-label")).toHaveText("Elevation");
          yield* play
            .expect(Locator.attr("data-steady"))
            .toHaveText(/^Steady repsDecoupling -?\d+\.\d% Efficiency \d+\.\d{2} W\/bpm$/u);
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
            .expect(HtmlLocator.role("region", { name: "Power duration" }))
            .toHaveText(/CP 301 W/u);
          const history = play.root.get(HtmlLocator.role("table", { name: "Critical power" }));
          const types = Arr.map(Locator.all(history, Locator.className("rr-fit-type")), (badge) =>
            Locator.textOf(badge),
          );
          expect(types).toStrictEqual(["Test", "Auto"]);
        }),
      );

      it.effect("shows the same CP change in the ribbon as in the hero", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("group", { name: "Critical power" }))
            .toHaveText(/^Critical power301W\+5 W since /u);
          yield* play
            .expect(HtmlLocator.role("region", { name: "Training telemetry" }))
            .toHaveText("CP301 W +5 WLast 7 days0.0 kmRuns0Last testThu 3 Dec");
        }),
      );

      it.effect("lists every day of the chart period in the daily table", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const daily = HtmlLocator.role("table", { name: "Fitness, fatigue and form" });
          const rows = () => Locator.all(play.root.get(daily), Locator.tag("tr")).length;
          yield* play.expect(daily).toExist();
          expect(rows()).toBe(43);
          yield* play.click(HtmlLocator.role("button", { name: "1 year" }));
          expect(rows()).toBe(43);
          yield* play.click(HtmlLocator.role("button", { name: "6 weeks" }));
          expect(rows()).toBe(43);
        }),
      );
    },
  );

  layer(appTest("/fitness", apiRoutes({ ...seasonRoutes, "/runs": serverError }).layer), {
    buildPerTest: true,
  })("the fitness page when the runs do not load", (it) => {
    it.effect("marks the type of each CP as unknown", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(CP_TABLE).toExist();
        const types = cpTypes(play.root.get(CP_TABLE));
        expect(types).toHaveLength(2);
        expect(Arr.filter(types, (type) => type !== "Unknown")).toStrictEqual([]);
      }),
    );
  });

  layer(appTest("/fitness", apiRoutes({ ...seasonRoutes, "/fitness": strydOnlyFitness }).layer), {
    buildPerTest: true,
  })("the fitness page with only Stryd CP", (it) => {
    it.effect("shows the start CP above the CP history", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("region", { name: "Start CP" })).toExist();
        yield* play.expect(CP_TABLE).toExist();
        expect(cpTypes(play.root.get(CP_TABLE))).toHaveLength(11);
        yield* play
          .expect(
            Locator.inside(CP_TABLE, HtmlLocator.role("columnheader", { name: "Stryd CP W" })),
          )
          .toExist();
      }),
    );
  });

  layer(appTest("/fitness", apiRoutes({ ...seasonRoutes, "/fitness": noFitness }).layer), {
    buildPerTest: true,
  })("the fitness page before a CP fit", (it) => {
    it.effect("says that CP is not fitted and shows the efforts that the fit needs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("region", { name: "Start CP" })).toExist();
        yield* play
          .expect(HtmlLocator.role("table", { name: "Efforts in 90 days" }))
          .toHaveText(/3 min.*5 min.*12 min/u);
        yield* play
          .expect(HtmlLocator.role("region", { name: "Training telemetry" }))
          .toHaveText("CPNot fittedLast 7 days0.0 kmRuns0Last testThu 3 Dec");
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
        "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
        "/account/sessions": { status: 200, body: { version: 1, sessions: [] } },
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
        const steps = play.root.get(HtmlLocator.role("list", { name: "Getting started" }));
        expect(
          Arr.map(Locator.all(steps, Locator.tag("li")), (step) => Locator.textOf(step)),
        ).toStrictEqual([
          "1Import or record a runImport FIT files",
          "2Pair your WatchPair Watch",
          "3Set critical powerSchedule CP testEnter start CP",
        ]);
        const empty = play.root.get(Locator.attr("data-state", "empty"));
        expect(Locator.all(empty, Locator.tag("p"))).toStrictEqual([]);
        yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toBeAbsent();
      }),
    );
  });
});
