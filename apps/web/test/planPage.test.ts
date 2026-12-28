import { describe, expect, layer } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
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
import { apiRoutes, samplePlan, workoutRoutes } from "./apiFake.ts";
import { goToPage } from "./support/pageMoves.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** The phase of each week of the race plan: base, build, peak, taper, and the race week. */
const RACE_PLAN_PHASES = [
  "base",
  "base",
  "base",
  "base",
  "build",
  "build",
  "build",
  "build",
  "peak",
  "taper",
  "taper",
  "race",
] as const;

/** A marathon plan with a 5:30:00 goal whose last week is in the race phase. */
const racePlan: TrainingPlan = {
  ...samplePlan,
  goalRace: {
    name: "Slow marathon",
    date: "2027-03-07",
    distanceKm: 42.195,
    targetMinSec: 19_800,
    targetMaxSec: 19_800,
  },
  blockWeeks: Arr.map(samplePlan.blockWeeks, (week, index) => ({
    ...week,
    phase: RACE_PLAN_PHASES[index] ?? week.phase,
  })),
};

const planOk = { status: 200, body: { version: 1, plan: racePlan } };

/** The prediction of a runner with a CP and too few runs with power. */
const tooFewRuns: PredictionDocument = {
  version: 1,
  modelVersion: "prediction-v1",
  computedAt: 1_797_000_000_000,
  cpWatts: 288,
  cpSource: "fitted",
  refusal: "too-few-runs",
  standard: [],
  history: [],
  backtest: { raceCount: 0, heldCount: 0, rows: [] },
};

/** The 500 answer of a store that is down. */
const serverError = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Store offline." },
};

const ribbon = HtmlLocator.role("region", { name: "Plan telemetry" });

/** The dot of the plan ribbon with the save state `name`. */
const ribbonDot = (name: string) => Locator.inside(ribbon, HtmlLocator.role("img", { name }));

/** The value of one cell of the plan ribbon. */
const ribbonValue = (cell: string) =>
  Locator.inside(Locator.attr("data-cell", cell), Locator.tag("dd"));

describe("the plan page", () => {
  layer(
    appTest("/plan", apiRoutes({ ...workoutRoutes, "/plan": planOk, "PUT /plan": planOk }).layer),
    { buildPerTest: true },
  )("/plan", (it) => {
    it.effect("names the race week as its label and the plan change do", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(Locator.text("Taper 2 wk", { exact: true })).toExist();
        yield* play.expect(Locator.text("Race 1 wk", { exact: true })).toExist();
        yield* play.expect(Locator.attr("aria-label", "Week 12, Race, budget 410")).toExist();
        yield* play
          .expect(HtmlLocator.role("group", { name: "Race, Slow marathon, 7 Mar 2027" }))
          .toExist();
        // The calendar has a row for the planned load of the runs, which is another value.
        const season = HtmlLocator.role("region", { name: "Season" });
        yield* play
          .expect(Locator.inside(season, Locator.text("Budget", { exact: true })))
          .toExist();
        yield* play.expect(Locator.inside(season, Locator.text("Planned load"))).toBeAbsent();
      }),
    );

    it.effect("shows the goal fields only after Edit goal", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* goToPage("/plan/race");
        const edit = HtmlLocator.role("button", { name: "Edit goal" });
        const goal = HtmlLocator.label("Target time");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(goal).toBeAbsent();
        yield* play.expect(HtmlLocator.role("group", { name: "Distance" })).toBeAbsent();

        yield* play.click(edit);
        yield* play.expect(HtmlLocator.label("Race", { exact: true })).toBeFocused();
        yield* play.expect(goal).toExist();
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:30:00");

        yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
        yield* play.expect(goal).toBeAbsent();
        yield* play.expect(edit).toBeFocused();
      }),
    );

    it.effect("keeps the range axis to a few ticks for a 5:30:00 marathon goal", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* goToPage("/plan/race");
        yield* play.expect(HtmlLocator.role("img", { name: /^Predicted / })).toExist();
        const ticks = play.root.all(Locator.className("rr-plan-range-tick"));
        const major = play.root.all(
          Locator.inside(
            Locator.className("rr-plan-range-axis"),
            Locator.attr("data-major", "true"),
          ),
        );
        expect(ticks.length).toBeGreaterThanOrEqual(3);
        expect(ticks.length).toBeLessThanOrEqual(13);
        expect(major.length).toBeGreaterThanOrEqual(2);
        expect(major.length).toBeLessThanOrEqual(6);
      }),
    );
  });

  layer(
    appTest(
      "/plan",
      apiRoutes({
        ...workoutRoutes,
        "/plan": planOk,
        "/prediction": { status: 200, body: tooFewRuns },
      }).layer,
    ),
    { buildPerTest: true },
  )("/plan without runs", (it) => {
    it.effect("shows a short label without a prediction", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("region", { name: "A race" }))
          .toHaveText(/Finish rangeNeeds 3 runs with power/u);
        yield* goToPage("/plan/race");
        yield* play.expect(Locator.className("rr-plan-gap")).toHaveText("Needs 3 runs with power");
        yield* play.expect(HtmlLocator.role("img", { name: /^Predicted / })).toBeAbsent();
      }),
    );
  });

  layer(
    appTest(
      "/plan",
      apiRoutes({
        ...workoutRoutes,
        "/plan": planOk,
        "PUT /plan": [serverError, planOk, serverError],
      }).layer,
    ),
    { buildPerTest: true },
  )("/plan", (it) => {
    it.effect("shows a failed save and the unsaved goal in the ribbon until a save works", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const retry = HtmlLocator.role("button", { name: "Retry" });
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(ribbonDot("Synced")).toExist();
        yield* play.expect(ribbonValue("target")).toHaveText("5:30:00");

        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
        yield* play.expect(retry).toExist();
        yield* play.expect(ribbonDot("Not saved")).toExist();
        yield* play.expect(ribbonDot("Synced")).toBeAbsent();

        yield* play.click(retry);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(ribbonDot("Synced")).toExist();

        yield* goToPage("/plan/race");
        const goal = HtmlLocator.label("Target time");
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        yield* play.type(goal, "5:20:00");
        yield* play.click(HtmlLocator.role("button", { name: "Save goal" }));
        yield* play.expect(retry).toExist();
        yield* play.expect(ribbonDot("Not saved")).toExist();
        yield* play.expect(ribbonValue("target")).toHaveText("5:20:00");
      }),
    );
  });
});
