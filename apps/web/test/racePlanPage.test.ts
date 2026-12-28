/** The race plan on the race page for made-up runners: one who can hold the goal, one who cannot, and one without a CP. */
import { describe, expect, layer } from "@effect/vitest";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { UserSettings } from "@leveret/contract/Settings";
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
import {
  type Answer,
  apiRoutes,
  prepareRoutes,
  samplePlan,
  samplePrediction,
  sampleRoute,
  sampleSettings,
} from "./apiFake.ts";
import { plannedRun, planServer } from "./planFake.ts";

const card = HtmlLocator.role("region", { name: "Race power plan" });
const goalCard = HtmlLocator.role("region", { name: "Race goal" });
const inCard = (target: Locator.Locator) => Locator.inside(card, target);
const splits = HtmlLocator.role("table", { name: "Race power plan" });
const against = HtmlLocator.role("table", { name: "Goal and model" });

interface Runner {
  readonly goalSec?: number;
  readonly wPrimeJoules?: number;
  readonly prediction?: PredictionDocument | Answer;
  readonly settings?: Partial<UserSettings>;
  /** The answer of the fitness, when it is not the report. */
  readonly fitness?: Answer | ReadonlyArray<Answer>;
  /** `true` when the runner planned the route of the race on the race day. */
  readonly hasCourse?: boolean;
}

const fitnessOf = (wPrimeJoules: number | undefined): Answer => ({
  status: 200,
  body: {
    version: 1,
    latestCpWatts: 288,
    ...(wPrimeJoules === undefined ? {} : { latestWPrimeJoules: wPrimeJoules }),
    series: [],
    cpHistory: [],
  },
});

const failed: Answer = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};

const isAnswer = (value: PredictionDocument | Answer): value is Answer => "status" in value;

const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("heading", { name: /^Race$/u })).toExist();
  return play;
});

type Play = Effect.Success<typeof openPlan>;

const pageTest = <E>(
  name: string,
  runner: Runner,
  test: (play: Play) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const { goalSec = 6000, wPrimeJoules, prediction = samplePrediction, settings } = runner;
  const race = samplePlan.goalRace;
  const server = planServer(
    runner.hasCourse === true && race !== null
      ? [plannedRun("race-run", race.date, "easy", { routeId: "route_race" })]
      : [],
  );
  server.plan = {
    ...samplePlan,
    goalRace: race === null ? null : { ...race, targetMinSec: goalSec, targetMaxSec: goalSec },
  };
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/plan/race" }),
    AtomRegistry.layer,
    apiRoutes({
      ...prepareRoutes,
      ...server.routes,
      "/prediction": isAnswer(prediction) ? prediction : { status: 200, body: prediction },
      "/fitness": runner.fitness ?? fitnessOf(wPrimeJoules),
      "/settings": {
        status: 200,
        body: { version: 1, settings: { ...sampleSettings, ...settings } },
      },
      "/routes": {
        status: 200,
        body: {
          version: 1,
          routes: [
            {
              ...sampleRoute,
              id: "route_race",
              name: "City half",
              distanceM: 21_150,
              elevation: {
                source: "file",
                distanceM: [0, 5000, 10_000, 15_000, 21_100],
                elevationM: [0, 10, 0, 20, 20],
              },
            },
          ],
        },
      },
    }).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(card).toExist();
        yield* test(play);
      }),
    );
  });
};

const headsOf = (play: Play): ReadonlyArray<string> =>
  Arr.map(play.root.all(Locator.inside(splits, Locator.attr("scope", "col"))), Locator.textOf);

describe("the race plan of a goal that the runner can hold", () => {
  pageTest(
    "has the splits at the goal time with the W' that is left",
    { wPrimeJoules: 18_000 },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(splits).toHaveText(/Total and average.*1:40:00/su);
        yield* play.expect(splits).toHaveText(/Gel 1 at 7 km.*Gel 2 at 14 km/su);
        expect(headsOf(play)).toStrictEqual([
          "Segment",
          "Fuel",
          "Target W",
          "% CP",
          "Est. pace /km",
          "Split",
          "Cumulative",
          "W' left kJ",
        ]);
        yield* play.expect(splits).toHaveText(/18\.0/u);
        yield* play.expect(against).toBeAbsent();
        yield* play.expect(goalCard).toHaveText(/Goal1:40:00Predicted1:38:37 to 1:44:43/u);
        yield* play
          .expect(inCard(HtmlLocator.role("img", { name: "W' at 1:40:00: 18.0 kJ at the finish" })))
          .toExist();
      }),
  );

  pageTest(
    "has the climb of each split of the planned route",
    { wPrimeJoules: 18_000, hasCourse: true },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(card).toHaveText(/CourseCity half \+30 m/u);
        expect(headsOf(play)[1]).toBe("Climb m");
        expect(
          Arr.map(
            play.root.all(Locator.inside(splits, Locator.className("rr-plan-climb"))),
            Locator.textOf,
          ),
        ).toStrictEqual(["10", "0", "20", "0", "30"]);
      }),
  );

  pageTest("has no W' without a fitted value", {}, (play) =>
    Effect.gen(function* () {
      yield* play.expect(splits).toExist();
      expect(headsOf(play)).not.toContain("W' left kJ");
      yield* play.expect(inCard(HtmlLocator.role("img"))).toBeAbsent();
    }),
  );
});

describe("the race plan of a goal that the runner cannot hold", () => {
  pageTest(
    "says where the W' is empty and has the splits of the time of the model",
    { goalSec: 5100, wPrimeJoules: 18_000 },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(card).toHaveText(/W' empty at\d+\.\d km/u);
        yield* play.expect(against).toHaveText(/Time1:25:001:41:40/u);
        yield* play.expect(against).toHaveText(/W' at finish kJ0\.018\.0/u);
        yield* play.expect(splits).toHaveText(/1:41:40/u);
        // No row of the split targets is at the goal time.
        expect(Locator.textOf(play.root.get(splits))).not.toContain("1:25:00");
      }),
  );

  pageTest(
    "reads in miles and in percent of CP",
    {
      goalSec: 5100,
      wPrimeJoules: 18_000,
      settings: { distanceUnit: "mi", powerDisplay: "percent_cp" },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(card).toHaveText(/W' empty at\d+\.\d mi/u);
        yield* play.expect(against).toHaveText(/Pace \/mi/u);
        expect(Locator.textOf(play.root.get(against))).not.toContain("Mean power W");
        expect(headsOf(play)).not.toContain("Target W");
        expect(headsOf(play)).toContain("Est. pace /mi");
      }),
  );

  pageTest("has the distance to the range when the W' lasts", { goalSec: 5700 }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(card).toHaveText(/Goal from range\u22123:37/u);
      yield* play.expect(splits).toHaveText(/1:41:40/u);
    }),
  );
});

describe("the race plan without a prediction", () => {
  const { goal: _goal, target: _target, cpWatts: _cp, ...rest } = samplePrediction;

  pageTest(
    "has times and no power without a CP",
    { prediction: { ...rest, standard: [], refusal: "no-cp" } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(goalCard).toHaveText(/Goal1:40:00No CP/u);
        yield* play.expect(splits).toHaveText(/1:40:00/u);
        expect(headsOf(play)).toStrictEqual([
          "Segment",
          "Fuel",
          "Est. pace /km",
          "Split",
          "Cumulative",
        ]);
      }),
  );

  pageTest(
    "has no splits when the prediction did not load",
    {
      prediction: failed,
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(goalCard).toHaveText(/Prediction not loaded/u);
        yield* play.expect(splits).toBeAbsent();
      }),
  );
});

describe("the W' of the race plan", () => {
  const manual: PredictionDocument = { ...samplePrediction, cpSource: "manual" };

  pageTest(
    "is not the W' of the fit for a manual CP",
    { goalSec: 5100, wPrimeJoules: 18_000, prediction: manual },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(splits).toHaveText(/1:41:40/u);
        expect(headsOf(play)).not.toContain("W' left kJ");
        expect(Locator.textOf(play.root.get(card))).not.toContain("W' empty");
      }),
  );

  pageTest("is not necessary for a manual CP", { prediction: manual, fitness: failed }, (play) =>
    play.expect(splits).toHaveText(/1:40:00/u),
  );

  pageTest(
    "gives no split targets while it did not load, and gives them after a retry",
    { fitness: [failed, fitnessOf(18_000)] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(inCard(Locator.text("Not loaded"))).toExist();
        yield* play.expect(goalCard).toHaveText(/Goal1:40:00Predicted1:38:37 to 1:44:43/u);
        yield* play.expect(splits).toBeAbsent();
        yield* play.click(inCard(HtmlLocator.role("button", { name: "Retry" })));
        yield* play.expect(splits).toHaveText(/1:40:00/u);
        expect(headsOf(play)).toContain("W' left kJ");
      }),
  );
});
