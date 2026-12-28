import { describe, expect, it, layer } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { reviewSteps } from "../src/app/pages/review/steps.ts";
import { activeWeekNumber, parseGoalClock, RACE_METRES } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import { setupStyle } from "../src/app/setupStyle.ts";
import { apiRoutes, sampleSettings, sampleShoe, workoutDetail, workoutRoutes } from "./apiFake.ts";
import { blockWeeks } from "./blockWeeks.ts";
import { planServer } from "./planFake.ts";
import { seasonRoutes } from "./seasonFake.ts";
import { goToPage } from "./support/pageMoves.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

const manualSettings: UserSettings = {
  ...sampleSettings,
  cpMode: "manual",
  manualCpWatts: 298,
};

const manualSeasonRoutes = {
  ...seasonRoutes,
  "/settings": { status: 200, body: { version: 1, settings: manualSettings } },
};

/** The weeks with a deload, a B-race and a race week. */
const planWithBadges: TrainingPlan = {
  goalRace: {
    name: "Spring Half",
    date: "2027-03-28",
    distanceKm: 21.0975,
    targetMinSec: 5400,
    targetMaxSec: 5400,
  },
  blockWeeks: [
    ...Arr.take(blockWeeks("2027-01-04"), 10),
    {
      weekNumber: 11,
      startDate: "2027-03-15",
      phase: "taper",
      loadBudget: 240,
      longRunKm: 14,
      isDeload: false,
      isBRace: true,
    },
    {
      weekNumber: 12,
      startDate: "2027-03-22",
      phase: "race",
      loadBudget: 170,
      longRunKm: 21.1,
      isDeload: false,
      isBRace: false,
    },
  ],
  adaptations: [],
  updatedAt: 1_797_000_000_000,
  changeSeq: 1,
};

const badgeServer = planServer([]);
badgeServer.plan = { ...planWithBadges, revision: 1 };

describe("goal clock validation and active week", () => {
  it("rejects ambiguous 2-part shorthand and unrealistic times while accepting H:MM:SS", () => {
    expect(parseGoalClock("1:29", RACE_METRES.half)).toBeNull();
    expect(parseGoalClock("1:29", RACE_METRES.marathon)).toBeNull();
    expect(parseGoalClock("1:29", RACE_METRES["5k"])).toBeNull();
    expect(parseGoalClock("0:09:59", RACE_METRES.half)).toBeNull();
    expect(parseGoalClock("1:29:00", RACE_METRES.half)).toBe(5340);
    expect(parseGoalClock("2:58:30", RACE_METRES.marathon)).toBe(10_710);
    expect(parseGoalClock("22:00", RACE_METRES["5k"])).toBe(1320);
  });

  it("picks the current week from startDate and falls back to week 1 outside the block", () => {
    const weeks = blockWeeks("2027-01-04");
    expect(activeWeekNumber(weeks, "2027-01-01")).toBe(1);
    expect(activeWeekNumber(weeks, "2027-01-19")).toBe(3);
    expect(activeWeekNumber(weeks, "2027-06-01")).toBe(1);
    expect(activeWeekNumber(weeks, null)).toBe(1);
  });
});

describe("trimmed run steps", () => {
  it("recomputes clipped step duration and metrics inside the trim range", () => {
    const trimmed: RunDetailDocument = {
      ...workoutDetail,
      trim: { startSec: 100, endSec: 500 },
      columns: {
        ...workoutDetail.columns,
        elapsedSec: Array.from({ length: 401 }, (_, index) => index),
        distanceM: Array.from({ length: 401 }, (_, index) => index * 4),
        powerW: Array.from({ length: 401 }, () => 270),
        heartRateBpm: Array.from({ length: 401 }, () => 155),
        speedMps: Array.from({ length: 401 }, () => 4),
        cadenceSpm: Array.from({ length: 401 }, () => 180),
        altitudeM: Array.from({ length: 401 }, () => 10),
        lat: Array.from({ length: 401 }, () => null),
        lon: Array.from({ length: 401 }, () => null),
      },
    };
    const steps = reviewSteps(trimmed);
    expect(
      Arr.map(steps, (step) => ({
        startedAtSec: step.startedAtSec,
        endedAtSec: step.endedAtSec,
        actualDurationSec: step.actualDurationSec,
        actualDistanceM: step.actualDistanceM,
      })),
    ).toStrictEqual([
      { startedAtSec: 0, endedAtSec: 100, actualDurationSec: 100, actualDistanceM: 400 },
      { startedAtSec: 100, endedAtSec: 300, actualDurationSec: 200, actualDistanceM: 680 },
      { startedAtSec: 300, endedAtSec: 400, actualDurationSec: 100, actualDistanceM: 400 },
    ]);
  });

  it("recomputes the time in a heart rate and a pace target of a cut step", () => {
    const [first] = workoutDetail.stepResults ?? [];
    if (first === undefined) {
      return expect.fail("The workout has no step.");
    }
    const shareOf = (target: Partial<RunStepResult>): number | null | undefined => {
      const rows = Arr.makeBy(101, (index) => index);
      const [step] = reviewSteps({
        ...workoutDetail,
        trim: { startSec: 100, endSec: 200 },
        stepResults: [
          {
            ...first,
            startedAtSec: 0,
            endedAtSec: 300,
            plannedMinPowerW: null,
            plannedMaxPowerW: null,
            inTargetPct: 40,
            ...target,
          },
        ],
        columns: {
          ...workoutDetail.columns,
          elapsedSec: rows,
          distanceM: Arr.map(rows, (row) => row * 4),
          powerW: Arr.map(rows, () => null),
          heartRateBpm: Arr.map(rows, (row) => (row <= 50 ? 150 : 170)),
          speedMps: Arr.map(rows, (row) => (row <= 25 ? 4 : row === 26 ? 0 : 3)),
          cadenceSpm: Arr.map(rows, () => null),
          altitudeM: Arr.map(rows, () => null),
          lat: Arr.map(rows, () => null),
          lon: Arr.map(rows, () => null),
        },
      });
      return step?.inTargetPct;
    };
    expect(shareOf({ plannedMinHeartRateBpm: 140, plannedMaxHeartRateBpm: 160 })).toBe(51);
    expect(shareOf({ plannedMinPaceSecPerKm: 240, plannedMaxPaceSecPerKm: 260 })).toBe(26.3);
    expect(shareOf({})).toBeNull();
  });
});

describe("the row at the end of a cut step", () => {
  const [first] = workoutDetail.stepResults ?? [];
  const untargeted = { plannedMinPowerW: null, plannedMaxPowerW: null };
  const rows = Arr.makeBy(41, (index) => index);
  /** The rows of the first step hold `inside`, and the ones of the next step hold `next`. */
  const values = (inside: number, next: number) =>
    Arr.map(rows, (row) => (row < 20 ? inside : next));

  for (const { average, name, next, target, value } of [
    {
      name: "power",
      target: { plannedMinPowerW: 280, plannedMaxPowerW: 310 },
      average: "averagePowerW",
      value: 300,
      next: 200,
    },
    {
      name: "heart rate",
      target: { ...untargeted, plannedMinHeartRateBpm: 140, plannedMaxHeartRateBpm: 155 },
      average: "averageHeartRateBpm",
      value: 150,
      next: 100,
    },
    {
      name: "pace",
      target: { ...untargeted, plannedMinPaceSecPerKm: 240, plannedMaxPaceSecPerKm: 260 },
      average: "averageSpeedMps",
      value: 4,
      next: 2,
    },
  ] as const) {
    it(`belongs to the next step: ${name}`, () => {
      if (first === undefined) {
        return expect.fail("The workout has no step.");
      }
      const steps = reviewSteps({
        ...workoutDetail,
        trim: { startSec: 10, endSec: 50 },
        stepResults: [
          { ...first, ...target, startedAtSec: 0, endedAtSec: 30 },
          { ...first, ...target, startedAtSec: 30, endedAtSec: 60 },
        ],
        columns: {
          ...workoutDetail.columns,
          elapsedSec: rows,
          distanceM: Arr.map(rows, (row) => row * 4),
          powerW: values(300, 200),
          heartRateBpm: values(150, 100),
          speedMps: values(4, 2),
          cadenceSpm: Arr.map(rows, () => null),
          altitudeM: Arr.map(rows, () => null),
          lat: Arr.map(rows, () => null),
          lon: Arr.map(rows, () => null),
        },
      });
      expect(steps[0]).toMatchObject({ inTargetPct: 100, [average]: value, actualDistanceM: 80 });
      expect(steps[1]).toMatchObject({ inTargetPct: 0, [average]: next });
    });
  }
});

describe("QA polish across web pages", () => {
  layer(appTest("/runs", apiRoutes(seasonRoutes).layer), { buildPerTest: true })("/runs", (it) => {
    it.effect(
      "shows filtered run count, run title tooltips, and Clear filters on empty match",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(Locator.className("rr-page-count")).toHaveText("11 runs");
          const firstLink = Option.getOrUndefined(
            Arr.findFirst(play.root.all(Locator.tag("a")), (node) => {
              const href = node.attrs?.["href"];
              return (
                typeof href === "string" &&
                Str.startsWith("/runs/")(href) &&
                href !== AppRoute.Trash.href()
              );
            }),
          );
          expect(firstLink?.attrs?.["title"]).toBeDefined();

          yield* play.type(HtmlLocator.label("Search runs"), "no-such-run-xyz");
          yield* play.expect(Locator.className("rr-page-count")).toHaveText("0 of 11 runs");
          yield* play.expect(Locator.text("No matching runs.")).toExist();
          yield* play.click(HtmlLocator.role("button", { name: "Clear filters" }));
          yield* play.expect(Locator.className("rr-page-count")).toHaveText("11 runs");
        }),
    );
  });

  layer(appTest("/fitness", apiRoutes(manualSeasonRoutes).layer), { buildPerTest: true })(
    "/fitness manual CP",
    (it) => {
      it.effect("uses effectiveCp in TelemetryRibbon and Fitness hero", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("region", { name: "Training telemetry" }))
            .toHaveText(/CP298 W/u);
          yield* play
            .expect(HtmlLocator.role("group", { name: "Critical power" }))
            .toHaveText(/Critical power298WManual/u);
        }),
      );
    },
  );

  layer(
    appTest(
      "/plan",
      apiRoutes({
        ...manualSeasonRoutes,
        "/plan": { status: 200, body: { version: 1, plan: null } },
      }).layer,
    ),
    { buildPerTest: true },
  )("/plan manual CP", (it) => {
    it.effect("notes Keep in the CP update of the plan", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Keep 298 W" }));
        yield* play
          .expect(Locator.className("rr-cp-update-status"))
          .toHaveText("Keeping 298 W for this visit.");
      }),
    );
  });

  layer(appTest("/prepare", apiRoutes(seasonRoutes).layer), { buildPerTest: true })(
    "/prepare workouts",
    (it) => {
      it.effect("uses fitted W' in WorkoutBuilder when a CP fit is available", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
          yield* play.expect(Locator.text("W' (fitted)")).toExist();
          yield* play.expect(Locator.text("18.0 kJ")).toExist();
        }),
      );
    },
  );

  layer(
    appTest(
      "/plan",
      apiRoutes({
        ...workoutRoutes,
        ...badgeServer.routes,
      }).layer,
    ),
    { buildPerTest: true },
  )("/plan", (it) => {
    it.effect(
      "rejects 1:29 goal shorthand, renders Deload/B-race/Race badges, and updates Race Power Plan",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const goal = HtmlLocator.label("Target time");
          const status = HtmlLocator.role("status");
          const store = HtmlLocator.role("button", { name: "Save goal" });
          yield* play.expect(status).toHaveText("Saved");
          yield* play.expect(Locator.text("W4, deload")).toExist();
          yield* play.expect(Locator.text("B-race")).toExist();
          yield* play.expect(Locator.attr("aria-label", "Week 12, Race, budget 170")).toExist();

          yield* goToPage("/plan/race");
          yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
          const powerPlan = HtmlLocator.role("region", { name: "Race power plan" });
          yield* play.expect(powerPlan).toHaveText(/1:30:00/u);

          yield* play.type(goal, "1:29");
          yield* play.expect(goal).toHaveAttribute("aria-invalid", "true");
          yield* play.expect(store).toHaveAttribute("disabled", "");

          yield* play.type(goal, "1:25:00");
          yield* play.click(store);
          yield* play.expect(status).toHaveText("Saved");
          yield* play.expect(powerPlan).toHaveText(/1:25:00/u);
        }),
    );
  });

  layer(
    appTest(
      "/settings",
      apiRoutes({
        ...workoutRoutes,
        "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
        "GET /shoes": [
          {
            status: 200,
            body: {
              version: 1,
              shoes: [
                {
                  ...sampleShoe,
                  id: "shoe-over",
                  customName: null,
                  startingKm: 100,
                  loggedKm: 600,
                  limitKm: 650,
                  retiredAt: null,
                },
              ],
            },
          },
          {
            status: 200,
            body: {
              version: 1,
              shoes: [
                {
                  ...sampleShoe,
                  id: "shoe-over",
                  customName: null,
                  startingKm: 100,
                  loggedKm: 600,
                  limitKm: 650,
                  retiredAt: null,
                },
                {
                  ...sampleShoe,
                  id: "shoe-new",
                  brand: "Nike",
                  model: "Pegasus 41",
                  customName: null,
                  startingKm: 0,
                  loggedKm: 0,
                  limitKm: 650,
                  defaultFamilies: [],
                  retiredAt: null,
                },
              ],
            },
          },
        ],
        "POST /shoes": {
          status: 201,
          body: {
            version: 1,
            shoe: {
              ...sampleShoe,
              id: "shoe-new",
              brand: "Nike",
              model: "Pegasus 41",
              customName: null,
              startingKm: 0,
              loggedKm: 0,
              limitKm: 650,
              defaultFamilies: [],
              retiredAt: null,
            },
          },
        },
        "/account/sessions": {
          status: 200,
          body: {
            version: 1,
            sessions: [
              {
                id: "sess-1",
                label: "MacBook",
                scope: "full",
                current: true,
                createdAt: 1_790_000_000_000,
                expiresAt: 1_800_000_000_000,
              },
            ],
          },
        },
        "/account/deletion": [
          {
            status: 200,
            body: {
              version: 1,
              scheduledFor: null,
              counts: {
                runs: 2,
                routes: 1,
                stretches: 1,
                shoes: 1,
                workouts: 0,
                scheduledRuns: 0,
                sessions: 1,
              },
            },
          },
          {
            status: 200,
            body: {
              version: 1,
              scheduledFor: null,
              counts: {
                runs: 2,
                routes: 1,
                stretches: 1,
                shoes: 2,
                workouts: 0,
                scheduledRuns: 0,
                sessions: 1,
              },
            },
          },
        ],
      }).layer,
    ),
    { buildPerTest: true },
  )("/settings", (it) => {
    it.effect(
      "shows Over limit badge on active shoes, warns about watch sign-out, and refreshes deletion counts",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const tab = (name: string) => HtmlLocator.role("tab", { name });
          yield* play.expect(Locator.text("Over limit")).toExist();
          yield* play.click(tab("Account"));
          yield* play.expect(Locator.attr("data-counts")).toHaveText(/1 shoe/u);

          yield* play.click(HtmlLocator.role("button", { name: "Delete account" }));
          yield* play
            .expect(HtmlLocator.role("group", { name: "Delete account" }))
            .toHaveText(
              /^Ends nowWatch, other sessions, MCP tokensAfter a cancelSign in and pair again/u,
            );

          yield* play.click(tab("General & Units"));
          yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
          yield* play.type(HtmlLocator.label("Brand"), "Nike");
          yield* play.type(HtmlLocator.label("Model"), "Pegasus 41");
          const form = HtmlLocator.role("form", { name: "Add shoe" });
          yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
          yield* play.click(tab("Account"));
          yield* play.expect(Locator.attr("data-counts")).toHaveText(/2 shoes/u);
        }),
    );
  });
});

describe("the setup stylesheet", () => {
  it("keeps the zone names for screen readers on a narrow screen", () => {
    const rules = Arr.filter(Str.split(setupStyle, "}"), (rule) =>
      Str.includes("rr-set-zone-name")(rule),
    );
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule).not.toMatch(/display:\s*none|visibility:\s*hidden/u);
    }
  });

  it("lays out the Account tab in two columns with no empty column", () => {
    expect(setupStyle).toContain(
      ".rr-set-account { display: grid; grid-template-columns: 404px minmax(0, 1fr); align-items: start; gap: 16px; }",
    );
    expect(setupStyle).not.toMatch(/\.rr-set-account > [^{]*\{[^}]*grid-column/u);
  });
});
