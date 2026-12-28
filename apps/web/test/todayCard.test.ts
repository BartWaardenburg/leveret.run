/** Today on the plan page for made-up runners: a planned run, a done run, and the workouts that fit a free day. */
import { describe, expect, layer } from "@effect/vitest";
import type { TodaySuggestionDocument } from "@leveret/contract/Generation";
import type { PreparedStep } from "@leveret/contract/PreparedRun";
import type { RunStepResult, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { Workout } from "@leveret/contract/Workout";
import { palette } from "@leveret/tokens/tokens";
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
  runDetail,
  sampleRun,
  sampleSettings,
} from "./apiFake.ts";
import { plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

const TODAY = "2026-12-22";
const LAST = "2026-12-11";
const card = HtmlLocator.role("region", { name: "Today" });
const inCard = (target: Locator.Locator) => Locator.inside(card, target);
const readouts = inCard(Locator.className("rr-today-readouts"));
const table = (name: string) => inCard(HtmlLocator.role("table", { name }));

const step = (name: string, kind: PreparedStep["kind"], minWatts: number, maxWatts: number) =>
  ({
    name,
    kind,
    end: { type: "time", seconds: 240 },
    target: { type: "power", minWatts, maxWatts },
  }) satisfies PreparedStep;

/** The steps of the threshold reps for a CP of 288 W, with each round. */
const steps: ReadonlyArray<PreparedStep> = [
  step("Warm-up", "warmUp", 200, 230),
  ...Arr.flatten(
    Arr.replicate([step("Threshold", "work", 282, 294), step("Recovery", "recovery", 187, 216)], 5),
  ),
  step("Cool-down", "coolDown", 188, 217),
];

const result = (low: number, high: number, done: number): RunStepResult => ({
  stepIndex: 1,
  name: "Threshold",
  kind: "work",
  startedAtSec: 600,
  endedAtSec: 840,
  actualDurationSec: 240,
  actualDistanceM: 1000,
  averagePowerW: done,
  averageHeartRateBpm: null,
  averageSpeedMps: null,
  plannedDurationSec: 240,
  plannedDistanceM: null,
  plannedMinPowerW: low,
  plannedMaxPowerW: high,
  inTargetPct: 80,
});

const recorded = (id: string, localDate: string, change: Partial<RunSummary>): RunSummary => ({
  ...sampleRun,
  id,
  localDate,
  startedAt: Date.parse(`${localDate}T07:00:00Z`),
  durationSec: 3010,
  distanceM: 10_100,
  load: 61,
  ...change,
});

const lastRun = recorded("run_last", LAST, { cpWatts: 280 });
const todayRun = recorded("run_today", TODAY, { cpWatts: 288, durationSec: 3100 });
const donePlan = plannedRun("done-last", LAST, "reps-threshold", {
  status: "done",
  runId: "run_last",
});

interface Runner {
  readonly scheduled: PlanServer["runs"];
  readonly runs?: ReadonlyArray<RunSummary>;
  readonly settings?: Partial<UserSettings>;
  readonly suggestion?: Partial<TodaySuggestionDocument>;
  /** The answer of the detail of the last run, when it is not the run. */
  readonly last?: Answer;
}

const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("heading", { name: "Training plan" })).toExist();
  return play;
});

type Play = Effect.Success<typeof openPlan>;

const detail = (run: RunSummary, stepResults: ReadonlyArray<RunStepResult>): Answer => ({
  status: 200,
  body: { ...runDetail, run, stepResults },
});

const pageTest = <E>(
  name: string,
  { scheduled, runs = [], settings, suggestion, last }: Runner,
  test: (play: Play) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/plan" }),
    AtomRegistry.layer,
    apiRoutes({
      ...prepareRoutes,
      ...planServer(scheduled).routes,
      "/runs": { status: 200, body: { version: 1, runs } },
      "/runs/run_last": last ?? detail(lastRun, [result(274, 286, 281)]),
      "/runs/run_today": detail(todayRun, [result(282, 294, 290)]),
      "/settings": {
        status: 200,
        body: { version: 1, settings: { ...sampleSettings, ...settings } },
      },
      ...(suggestion === undefined
        ? {}
        : {
            "POST /workouts/today": {
              status: 200,
              body: {
                version: 1,
                date: TODAY,
                rulesVersion: "rules-v1",
                candidates: [],
                ...suggestion,
              },
            },
          }),
    }).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () => Effect.flatMap(openPlan, test));
  });
};

const planned = plannedRun("plan-today", TODAY, "reps-threshold", { steps });

/** 80 repeats of 30 s with a target in watts above the CP of 288 W. */
const hills: Workout = {
  ...workoutOf("reps-threshold"),
  elements: [
    {
      type: "repeat",
      count: 80,
      steps: [
        {
          type: "step",
          name: "Hill",
          kind: "work",
          end: { type: "seconds", seconds: 30 },
          target: { type: "watts", minWatts: 315, maxWatts: 330 },
        },
        {
          type: "step",
          name: "Recovery",
          kind: "recovery",
          end: { type: "seconds", seconds: 30 },
          target: { type: "none" },
        },
      ],
    },
  ],
};

describe("the planned run of today", () => {
  pageTest(
    "shows the steps with their targets and the last time beside the plan",
    { scheduled: [planned, donePlan], runs: [lastRun] },
    (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(table("Steps"))
          .toHaveText(/StepLengthFrom WTo W.*Warm-up10 min200230.*5 x 4 min282294/su);
        const run = table("Run of today");
        yield* play.expect(run).toHaveText(/MeasurePlanned11 Dec/u);
        yield* play.expect(run).toHaveText(/Time50:0050:10/u);
        yield* play.expect(run).toHaveText(/Work target from W282274/u);
        yield* play.expect(run).toHaveText(/Work done W-281Work in/u);
        const link = play.root.get(inCard(HtmlLocator.role("link", { name: "11 Dec" })));
        expect(link.attrs?.["href"]).toBe("/runs/run_last");
      }),
  );

  pageTest(
    "shows each day in percent of its own CP",
    {
      scheduled: [planned, donePlan],
      runs: [lastRun],
      settings: { powerDisplay: "percent_cp" },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(table("Steps")).toHaveText(/5 x 4 min98102/u);
        yield* play.expect(table("Run of today")).toHaveText(/Work target to % CP102102/u);
        yield* play.expect(table("Run of today")).toHaveText(/Work done % CP-100Work in/u);
      }),
  );

  pageTest(
    "keeps the watts of a last run without a CP beside a plan in percent of CP",
    {
      scheduled: [planned, donePlan],
      runs: [recorded("run_last", LAST, {})],
      settings: { powerDisplay: "percent_cp" },
    },
    (play) =>
      Effect.gen(function* () {
        const run = table("Run of today");
        yield* play.expect(run).toHaveText(/Work target from % CP98-Work target from W-274Work/u);
        yield* play.expect(run).toHaveText(/Work target to % CP102-Work target to W-286Work/u);
        yield* play.expect(run).toHaveText(/Work done W-281Work in/u);
        expect(Locator.textOf(play.root.get(run))).not.toContain("Work done % CP");
      }),
  );

  pageTest(
    "shows the values of a plan without a last time as readouts and not as a table",
    { scheduled: [plannedRun("sparse", TODAY, "reps-threshold", { totals: { seconds: 3000 } })] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(readouts).toHaveText("Time50:00");
        yield* play.expect(table("Run of today")).toBeAbsent();
        yield* play.expect(table("Steps")).toExist();
      }),
  );

  pageTest(
    "shows a table and no readouts when the plan has a run to compare with",
    { scheduled: [planned, donePlan], runs: [lastRun] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(table("Run of today")).toExist();
        yield* play.expect(readouts).toBeAbsent();
      }),
  );

  pageTest(
    "gives each run of the day its own part with its own readouts",
    { scheduled: [planned, plannedRun("second", TODAY, "easy")] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(table("Run of today")).toBeAbsent();
        const parts = play.root.all(
          Locator.inside(Locator.className("rr-today-runs"), Locator.className("rr-today-run")),
        );
        expect(parts).toHaveLength(2);
        expect(play.root.all(readouts)).toHaveLength(2);
      }),
  );

  pageTest(
    "numbers the work in the strip and names the parts around it",
    { scheduled: [planned] },
    (play) =>
      play
        .expect(inCard(Locator.className("rr-today-strip")))
        .toHaveText("Warm-up 10 min12345Cool-down 10 min"),
  );

  pageTest("keeps the gaps of a strip with few segments", { scheduled: [planned] }, (play) =>
    play.expect(inCard(Locator.className("rr-today-strip"))).toHaveAttribute("data-dense", "false"),
  );

  pageTest(
    "draws each segment of 80 repeats without gaps, in the colour of work above CP",
    { scheduled: [plannedRun("hills", TODAY, "reps-threshold", { workout: hills })] },
    (play) =>
      Effect.gen(function* () {
        const strip = inCard(Locator.className("rr-today-strip"));
        yield* play.expect(strip).toHaveAttribute("data-dense", "true");
        const work = play.root.all(Locator.inside(strip, Locator.attr("data-kind", "work")));
        expect(work).toHaveLength(80);
        expect(Arr.dedupe(Arr.map(work, ({ attrs }) => attrs?.["style"]))).toStrictEqual([
          `background:${palette.deepHeather};flex-grow:30`,
        ]);
      }),
  );

  pageTest("says that there is no last time", { scheduled: [planned] }, (play) =>
    play
      .expect(inCard(Locator.className("rr-today-last")))
      .toHaveText("Last time: none in 180 days"),
  );

  pageTest(
    "keeps the workout when the last run does not load",
    { scheduled: [planned, donePlan], runs: [lastRun], last: { status: 500, body: {} } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(inCard(Locator.text("Not loaded"))).toExist();
        yield* play.expect(table("Steps")).toExist();
      }),
  );

  pageTest(
    "shows the result after the run",
    {
      scheduled: [{ ...planned, status: "done", runId: "run_today" }, donePlan],
      runs: [todayRun, lastRun],
    },
    (play) =>
      Effect.gen(function* () {
        const run = table("Run of today");
        yield* play.expect(run).toHaveText(/MeasurePlannedDone11 Dec/u);
        yield* play.expect(run).toHaveText(/Time50:0051:4050:10/u);
        yield* play.expect(run).toHaveText(/Work done W-290281Work in/u);
      }),
  );

  pageTest("shows a recorded run without a plan", { scheduled: [], runs: [todayRun] }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(readouts).toHaveText(/^Time51:40Distance km10\.10Load61/u);
      yield* play.expect(table("Run of today")).toBeAbsent();
      yield* play.expect(table("Steps")).toBeAbsent();
      yield* play.expect(inCard(Locator.className("rr-today-strip"))).toBeAbsent();
    }),
  );
});

describe("a free day", () => {
  pageTest(
    "shows each workout with its reason and steps, the form and the load left",
    {
      scheduled: [],
      suggestion: {
        form: -12.4,
        weekLoadLeft: 143,
        candidates: [
          {
            source: { type: "template", templateId: "reps-threshold", values: {} },
            workout: workoutOf("reps-threshold"),
            steps,
            rule: "T5",
            totals: { seconds: 3000, load: 62 },
          },
        ],
      },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(inCard(Locator.className("rr-today-facts")))
          .toHaveText("Form\u221212Week load left143");
        yield* play.expect(table("Workouts for today")).toHaveText(/Hard run of the phase/u);
        yield* play.expect(table("Workouts for today")).toHaveText(/5 x 4 min 282-294 W/u);
      }),
  );
});

describe("the days of the week", () => {
  pageTest("show the target of a planned run", { scheduled: [planned] }, (play) =>
    play.expect(Locator.className("rr-cal-target")).toHaveText("5 x 4 min 282-294 W"),
  );
});
