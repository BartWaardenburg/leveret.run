/** The powers of the pages in percent of CP, for a runner who chose that in the settings. */
import { describe, expect, layer } from "@effect/vitest";
import type { RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import * as Str from "effect/String";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  emptyWeek,
  prepareRoutes,
  samplePlan,
  samplePrediction,
  sampleSettings,
  urlsOf,
  workoutDetail,
  workoutRun,
} from "./apiFake.ts";

/** The fits on the active scale: they are not the CP of the run, which another power source measured. */
const history = [
  { date: "2026-10-15", leveretCpWatts: 280, strydCpWatts: null, runId: workoutRun.id },
  { date: "2026-12-01", leveretCpWatts: 300, strydCpWatts: null, runId: "run-later" },
];

/** The run with the CP of its day, on the scale of its power source. */
const measuredRun = { ...workoutRun, cpWatts: 250 };

const routesOf = (
  powerDisplay: "watts" | "percent_cp",
  cpHistory: ReadonlyArray<(typeof history)[number]>,
  runs: ReadonlyArray<RunSummary> = [measuredRun],
) =>
  apiRoutes({
    ...prepareRoutes,
    ...emptyWeek,
    "/runs": { status: 200, body: { version: 1, runs } },
    "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
    "/prediction": { status: 200, body: samplePrediction },
    [`/runs/${workoutRun.id}`]: {
      status: 200,
      body: { ...workoutDetail, run: runs[0] ?? workoutRun },
    },
    "/settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, powerDisplay } },
    },
    "/fitness": {
      status: 200,
      body: {
        version: 1,
        latestCpWatts: cpHistory.length === 0 ? null : 300,
        series: [],
        cpHistory,
        unreadableIds: [],
        unreadableCpIds: [],
      },
    },
  });

const appTest = (url: string, api: ReturnType<typeof apiRoutes>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

const open = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("heading", { level: 1 })).toExist();
  yield* TestClock.adjust("1 second");
  return play;
});

const table = (name: string) => HtmlLocator.role("table", { name });

const heads = (play: Effect.Success<typeof open>, name: string): ReadonlyArray<string> =>
  Arr.map(
    play.root.all(Locator.inside(table(name), HtmlLocator.role("columnheader"))),
    Locator.textOf,
  );

const review = `/runs/${workoutRun.id}`;

describe("a review in percent of CP", () => {
  const api = routesOf("percent_cp", history);
  layer(appTest(review, api))((it) => {
    it.effect("counts with the CP of the day of the run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        expect(heads(play, "Steps")).toContain("Power % CP");
        expect(heads(play, "Steps")).toContain("Target 116\u2013124% CP");
        const steps = Locator.textOf(play.root.get(table("Steps")));
        expect(steps).toContain("@ 116\u2013124% CP");
        expect(steps).toContain("120");
        const main = Locator.textOf(play.root.get(HtmlLocator.role("main")));
        expect(main).toContain("120% CP work avg");
        // The efficiency is the only value in watts.
        expect(Str.replaceAll("W/bpm", "")(main)).not.toMatch(/\d W\b| W\b/u);
      }),
    );
  });
});

describe("a review without a CP", () => {
  const api = routesOf("percent_cp", history, [workoutRun]);
  layer(appTest(review, api))((it) => {
    it.effect("shows watts", () =>
      Effect.gen(function* () {
        const play = yield* open;
        expect(heads(play, "Steps")).toContain("Power W");
        expect(heads(play, "Steps")).toContain("Target 290\u2013310 W");
      }),
    );
  });
});

describe("the runs list", () => {
  const powers = (play: Effect.Success<typeof open>): ReadonlyArray<string> =>
    Arr.map(play.root.all(Locator.attr("data-col", "power")), Locator.textOf);
  const other = { ...workoutRun, id: "run-other", averagePowerW: 210 };
  for (const [name, api, expected] of [
    [
      "has the share of the CP of each run, and watts for a run without a CP",
      routesOf("percent_cp", history, [{ ...measuredRun, averagePowerW: 225 }, other]),
      ["Power % CP", "Power 90 % CP", "Power 210 W"],
    ],
    [
      "has watts in the head when no run has a CP",
      routesOf("percent_cp", history, [other]),
      ["Power W", "Power 210 W"],
    ],
    [
      "has watts for a runner who chose watts",
      routesOf("watts", history, [{ ...measuredRun, averagePowerW: 225 }]),
      ["Power W", "Power 225 W"],
    ],
  ] as const) {
    layer(appTest("/", api))((it) => {
      it.effect(name, () =>
        Effect.gen(function* () {
          const play = yield* open;
          expect(powers(play)).toEqual(expected);
        }),
      );
    });
  }
});

describe("a review in watts", () => {
  const api = routesOf("watts", history);
  layer(appTest(review, api))((it) => {
    it.effect("shows watts and does not read the CP history", () =>
      Effect.gen(function* () {
        const play = yield* open;
        expect(heads(play, "Steps")).toContain("Power W");
        expect(Arr.filter(urlsOf(api.requests), Str.endsWith("/fitness"))).toEqual([]);
      }),
    );
  });
});

describe("the step table of the workout builder", () => {
  for (const [name, api, expected] of [
    ["has only the target in percent of CP", routesOf("percent_cp", history), false],
    ["has the watts beside the percent", routesOf("watts", history), true],
    ["has the watts of the default CP without a CP", routesOf("percent_cp", []), true],
  ] as const) {
    layer(appTest("/prepare", api))((it) => {
      it.effect(name, () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
          const shown = heads(play, "Workout steps");
          expect(shown).toContain("Target");
          yield* play.expect(HtmlLocator.label("Work (% CP)")).toExist();
          expect(shown.includes("From W")).toBe(expected);
          expect(shown.includes("To W")).toBe(expected);
        }),
      );
    });
  }
});

describe("the split targets of the goal race", () => {
  for (const [name, setting, expected] of [
    ["have only the share of CP", "percent_cp", false],
    ["have the watts and the share", "watts", true],
  ] as const) {
    layer(appTest("/plan/race", routesOf(setting, history)))((it) => {
      it.effect(name, () =>
        Effect.gen(function* () {
          const play = yield* open;
          const shown = heads(play, "Race power plan");
          expect(shown).toContain("% CP");
          expect(shown.includes("Target W")).toBe(expected);
          // The unit is in the head, so no cell repeats it.
          yield* play
            .expect(
              Locator.inside(
                HtmlLocator.role("table", { name: "Race power plan" }),
                Locator.and(
                  Locator.className("rr-plan-share"),
                  Locator.text("%", { exact: false }),
                ),
              ),
            )
            .toBeAbsent();
        }),
      );
    });
  }
});
