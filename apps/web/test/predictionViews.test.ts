/** The race prediction on the plan page, the fitness page and the review of a run. */
import { describe, expect, layer } from "@effect/vitest";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  type ApiFake,
  apiRoutes,
  bodiesOf,
  pending,
  prepareRoutes,
  runDetail,
  samplePlan,
  samplePrediction,
  sampleRun,
  sent,
} from "./apiFake.ts";
import { seasonRoutes } from "./seasonFake.ts";
import { planServer } from "./planFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const table = (name: string) => HtmlLocator.role("table", { name });
const goal = HtmlLocator.role("region", { name: "Race goal" });
const inGoal = (target: Locator.Locator) => Locator.inside(goal, target);
const open = HtmlPlay.make(App, Router.props(AppRoute));

type Play = Effect.Success<typeof open>;

const services = (url: string, api: ApiFake) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api.layer).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** An API with the plan of `samplePlan` and one answer for the prediction. */
const planApi = (prediction: Answer | ReadonlyArray<Answer>): ApiFake =>
  apiRoutes({ ...prepareRoutes, ...planServer([]).routes, "/prediction": prediction });

const refused = (refusal: NonNullable<PredictionDocument["refusal"]>): Answer => ({
  status: 200,
  body: {
    version: 1,
    modelVersion: "prediction-v1",
    computedAt: 1,
    refusal,
    standard: [],
    history: [],
    backtest: { raceCount: 0, heldCount: 0, rows: [] },
  } satisfies PredictionDocument,
});

const down: Answer = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};
const ready: Answer = { status: 200, body: samplePrediction };

describe("the prediction of the goal race", () => {
  layer(services("/plan/race", planApi(ready)), { buildPerTest: true })((it) => {
    it.effect("shows the range, what the goal needs, the methods and the own races", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play
          .expect(inGoal(HtmlLocator.role("img", { name: /^Predicted 1:38:37 to 1:44:43/u })))
          .toExist();
        yield* play.expect(table("Goal needs")).toHaveText(/Time1:41:401:40:00\u22121:40/u);
        yield* play.expect(table("Goal needs")).toHaveText(/CP W288293\+5/u);
        yield* play.expect(table("Goal needs")).toHaveText(/Pace \/km4:494:44\u22120:05/u);
        yield* play.expect(table("Methods")).toHaveText(/Riegel1:42:40Daniels1:43:10/u);
        yield* play.expect(inGoal(Locator.text("Range from 3 races"))).toExist();
        yield* play.expect(table("Own races")).toBeAbsent();
        yield* play.click(button("Own races"));
        yield* play.expect(table("Own races")).toHaveText(/Median error2\.12 of 3$/u);
      }),
    );

    it.effect("shows the same range in the ribbon", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play
          .expect(Locator.inside(Locator.attr("data-cell", "predicted"), Locator.tag("dd")))
          .toHaveText("1:38:37 to 1:44:43");
      }),
    );
  });

  layer(services("/plan/race", planApi(refused("no-cp"))), { buildPerTest: true })((it) => {
    it.effect("links to the start CP without a CP", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table("Goal needs")).toHaveText(/Time-1:40:00-Pace/u);
        yield* play
          .expect(inGoal(HtmlLocator.role("link", { name: "No CP" })))
          .toHaveAttribute("href", "/fitness");
      }),
    );
  });

  layer(services("/plan/race", planApi(refused("too-few-runs"))), { buildPerTest: true })((it) => {
    it.effect("names the runs that it needs", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(inGoal(Locator.text("Needs 3 runs with power"))).toExist();
      }),
    );
  });

  layer(services("/plan/race", planApi(pending)), { buildPerTest: true })((it) => {
    it.effect("shows a busy place while it loads", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play
          .expect(inGoal(HtmlLocator.role("group", { name: "Prediction" })))
          .toHaveAttribute("aria-busy", "true");
      }),
    );
  });

  layer(services("/plan/race", planApi([down, ready])), { buildPerTest: true })((it) => {
    it.effect("reads again on Retry", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(inGoal(Locator.text("Prediction not loaded"))).toExist();
        yield* play.click(inGoal(button("Retry")));
        yield* play.expect(inGoal(Locator.text("Prediction not loaded"))).toBeAbsent();
        yield* play.expect(table("Methods")).toExist();
      }),
    );
  });
});

describe("the fitness page", () => {
  const { goal: _goal, goalRace: _race, target: _target, ...withoutGoal } = samplePrediction;
  const marathon = Arr.lastNonEmpty(Arr.appendAll([samplePrediction.standard[3]], []));

  layer(
    services(
      "/fitness",
      apiRoutes({ ...prepareRoutes, "/prediction": { status: 200, body: withoutGoal } }),
    ),
    { buildPerTest: true },
  )((it) => {
    it.effect("predicts the half marathon without a goal", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table("Prediction")).toHaveText(/Half marathon1:38:371:41:401:44:43$/u);
      }),
    );
  });

  layer(
    services(
      "/fitness",
      apiRoutes({
        ...prepareRoutes,
        "/prediction": { status: 200, body: { ...samplePrediction, goal: marathon } },
      }),
    ),
    { buildPerTest: true },
  )((it) => {
    it.effect("predicts the distance of the goal", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table("Prediction")).toHaveText(/Marathon3:28:333:35:003:41:27$/u);
      }),
    );
  });
});

describe("the prediction on the fitness page without a CP history", () => {
  const withoutCp = {
    ...prepareRoutes,
    "/runs": { status: 200, body: { version: 1, runs: [] } },
    "/fitness": {
      status: 200,
      body: { version: 1, latestCpWatts: null, series: [], cpHistory: [] },
    },
  };
  const fitnessTest = <E>(
    name: string,
    prediction: Answer | (() => Answer),
    test: (play: Play) => Effect.Effect<void, E, TestHost.TestHost>,
  ): void => {
    layer(services("/fitness", apiRoutes({ ...withoutCp, "/prediction": prediction })), {
      buildPerTest: true,
    })((it) => {
      it.effect(name, () =>
        Effect.gen(function* () {
          yield* test(yield* open);
        }),
      );
    });
  };

  fitnessTest("shows the race time", ready, (play) =>
    play.expect(table("Prediction")).toHaveText(/Half marathon1:38:371:41:401:44:43$/u),
  );

  fitnessTest("has the start CP instead of a link without a CP", refused("no-cp"), (play) =>
    Effect.gen(function* () {
      yield* play.expect(HtmlLocator.role("region", { name: "Start CP" })).toExist();
      yield* play.expect(Locator.text("No CP")).toExist();
      yield* play.expect(HtmlLocator.role("link", { name: "No CP" })).toBeAbsent();
    }),
  );

  const api = { isDown: true };
  fitnessTest(
    "loads again on Retry",
    () => (api.isDown ? down : ready),
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(table("Prediction")).toBeAbsent();
        api.isDown = false;
        yield* play.click(button("Retry"));
        yield* play.expect(table("Prediction")).toExist();
      }),
  );
});

describe("the model of the power duration", () => {
  layer(services("/fitness", apiRoutes({ ...prepareRoutes, ...seasonRoutes })), {
    buildPerTest: true,
  })((it) => {
    it.effect("shows each fact with its label and no sentence", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const model = Locator.className("rr-fit-model");
        yield* play
          .expect(model)
          .toHaveText(/^Model2 parametersW\u2032[\d.]+ kJ.*Fit error[\d.]+%$/u);
      }),
    );
  });
});

describe("the review of a run", () => {
  const path = `/runs/${sampleRun.id}`;
  const api = apiRoutes({
    ...prepareRoutes,
    "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
    [path]: {
      status: 200,
      body: {
        ...runDetail,
        predictionEffect: { distanceM: 21_097.5, beforeSeconds: 6130, afterSeconds: 6100 },
      },
    },
    [`PATCH ${path}`]: {
      status: 200,
      body: { version: 1, run: { ...sampleRun, isRace: true }, changeSeq: 9 },
    },
  });

  layer(services(path, api), { buildPerTest: true })((it) => {
    it.effect("shows the predicted time before and after the run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play
          .expect(table("Prediction"))
          .toHaveText("PredictionBeforeAfterChangeHalf marathon1:42:101:41:40\u22120:30");
      }),
    );

    it.effect("marks the run as a race and sends only that", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const race = HtmlLocator.label("Race");
        yield* play.click(button("Edit run"));
        yield* play.change(race, "yes");
        yield* play.click(button("Save changes"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { isRace: true, baseChangeSeq: sampleRun.changeSeq },
        ]);
      }),
    );
  });
});
