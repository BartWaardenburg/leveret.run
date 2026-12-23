/** The names of workouts with a distance, for a runner who reads miles. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { PlannedForRun, ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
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
  apiRoutes,
  prepareRoutes,
  gpsDetail,
  samplePlan,
  gpsRun,
  sampleSettings,
} from "./apiFake.ts";
import { plannedRun, planServer, workoutOf } from "./planFake.ts";

const planned: PlannedForRun = {
  scheduledRunId: "plan-1",
  date: "2026-10-15",
  workout: workoutOf("long"),
  totals: {},
};

const open = (
  url: string,
  runs: ReadonlyArray<ScheduledRun> = [plannedRun("plan-sat", "2026-12-26", "long")],
  workouts: ReadonlyArray<SavedWorkout> = [],
  workout = planned.workout,
) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    apiRoutes({
      ...prepareRoutes,
      "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
      ...planServer(runs, workouts).routes,
      [`/runs/${gpsRun.id}`]: {
        status: 200,
        body: { ...gpsDetail, planned: { ...planned, workout } },
      },
      "/settings": {
        status: 200,
        body: { version: 1, settings: { ...sampleSettings, distanceUnit: "mi" } },
      },
    }).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

const page = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

describe("the name of an 18 km run in miles", () => {
  it("is stored in kilometres", () => {
    expect(workoutOf("long").name).toBe("18 km long");
  });

  layer(open("/plan"))("/plan", (it) => {
    it.effect("shows in the week and in the sheet of the run", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.click(HtmlLocator.role("button", { name: "11.2 mi long" }));
        yield* play.expect(HtmlLocator.role("dialog", { name: "11.2 mi long" })).toExist();
      }),
    );
  });

  layer(open("/prepare?tab=workouts"))("/prepare", (it) => {
    it.effect("shows in the catalogue and in the builder", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.click(HtmlLocator.role("button", { name: /^11\.2 mi long/u }));
        yield* play.expect(HtmlLocator.role("region", { name: "11.2 mi long" })).toExist();
      }),
    );
  });

  layer(open(`/runs/${gpsRun.id}`))("/runs/:runId", (it) => {
    it.effect("shows in the plan line of the review", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.expect(Locator.className("rr-rv-planned")).toHaveText(/11\.2 mi long/u);
      }),
    );
  });
});

describe("the typed name of an 18 km run in miles", () => {
  const typed: SavedWorkout = {
    id: "typed-long",
    workout: { ...workoutOf("long"), id: "typed-long" },
    autoName: false,
    revision: 1,
    updatedAt: 1_797_000_000_000,
    deleted: false,
    changeSeq: 9,
  };
  const run: ScheduledRun = {
    ...plannedRun("plan-sat", "2026-12-26", "long"),
    source: { type: "saved", workoutId: typed.id },
    workout: typed.workout,
    workoutRevision: 1,
  };

  layer(open("/plan", [run], [typed]))("/plan", (it) => {
    it.effect("stays as it is in the week, in the sheet and in the list of workouts", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.click(HtmlLocator.role("button", { name: "18 km long" }));
        const dialog = HtmlLocator.role("dialog", { name: "18 km long" });
        yield* play.expect(dialog).toExist();
        yield* play
          .expect(Locator.inside(dialog, HtmlLocator.role("option", { name: "18 km long" })))
          .toExist();
      }),
    );
  });

  layer(open(`/runs/${gpsRun.id}`, [run], [typed], typed.workout))("/runs/:runId", (it) => {
    it.effect("stays as it is in the plan line of the review", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.expect(Locator.className("rr-rv-planned")).toHaveText(/18 km long/u);
      }),
    );
  });

  layer(open("/prepare?tab=workouts", [], [typed]))("/prepare", (it) => {
    it.effect("stays as it is in the catalogue and in the builder", () =>
      Effect.gen(function* () {
        const play = yield* page;
        yield* play.click(HtmlLocator.role("button", { name: /^18 km long/u }));
        yield* play.expect(HtmlLocator.role("region", { name: "18 km long" })).toExist();
      }),
    );
  });
});
