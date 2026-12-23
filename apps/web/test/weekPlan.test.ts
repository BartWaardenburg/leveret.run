/** The week card of the plan page: each state, and the writes of the runner. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { instantiate } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { rampOf, weekNumberOf } from "../src/app/pages/plan/week.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  bodiesOf,
  pending,
  posted,
  prepareRoutes,
  samplePlan,
  sampleRoute,
  sampleRun,
  sampleSettings,
  sent,
} from "./apiFake.ts";

const MORNING = Date.UTC(2026, 11, 22, 10);

const appTest = (api: ApiFake, timeZone = "UTC") =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/plan" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, timeZone),
  ).pipe(Layer.provideMerge(TestHost.layer()));

/** The plan page on Tuesday 22 December 2026. */
const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(MORNING);
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

const workoutOf = (id: string) => Effect.runSync(Effect.orDie(instantiate(id, {})));

/** A planned run of a template: 10 km and a load of 50. */
const plannedRun = (
  id: string,
  date: string,
  templateId: string,
  change: Partial<ScheduledRun> = {},
): ScheduledRun => ({
  id,
  date,
  source: { type: "template", templateId, values: {} },
  workout: workoutOf(templateId),
  status: "planned",
  revision: 2,
  updatedAt: 1_797_000_000_000,
  changeSeq: 9,
  steps: [],
  totals: { seconds: 3000, distanceM: 10_000, load: 50.4 },
  ...change,
});

const monday = { ...sampleRun, id: "run-monday", startedAt: Date.UTC(2026, 11, 21, 7), load: 61 };
const thursdayRun = plannedRun("plan-thu", "2026-12-24", "tempo", { routeId: sampleRoute.id });
const saturdayRun = plannedRun("plan-sat", "2026-12-26", "long", { revision: 5 });
const skippedRun = plannedRun("plan-fri", "2026-12-25", "easy", { status: "skipped" });

const weekOf = (...runs: ReadonlyArray<ScheduledRun>) => ({
  status: 200,
  body: { version: 1, today: "2026-12-22", timeZone: "UTC", cpWatts: 288, runs },
});
const written = {
  status: 200,
  body: { version: 1, runs: [], deletedIds: [], changeSeq: 12 },
};
const down = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};
const conflict = {
  status: 409,
  body: { _tag: "@leveret/contract/ConflictError", message: "The run changed." },
};

const planRoutes = {
  ...prepareRoutes,
  "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
  "/runs": { status: 200, body: { version: 1, runs: [monday] } },
};

const card = HtmlLocator.role("region", { name: "Weekly calendar" });
const button = (name: string) => HtmlLocator.role("button", { name });
const day = (date: string) => Locator.attr("data-date", date);
const inDay = (date: string, target: Locator.Locator) => Locator.inside(day(date), target);
const sheet = HtmlLocator.role("dialog");
const inSheet = (name: string) => Locator.inside(sheet, button(name));
const changed = Locator.className("rr-cal-changed");
const cells = Locator.className("rr-num");

/** The texts of the numeric cells of a day: the heads, then the values. */
const numbersOf = (play: Effect.Success<typeof openPlan>, date: string) =>
  Arr.map(play.root.all(inDay(date, cells)), Locator.textOf);

/** The operations of each batch that the page sent. */
const batchesOf = (api: ApiFake) =>
  bodiesOf(Arr.filter(posted(api), ({ url }) => Str.endsWith("/scheduled-runs/batch")(url)));

describe("the numbers of a week", () => {
  it("gives the ISO week, also around the new year", () => {
    expect(
      Arr.map(["2026-12-21", "2026-12-28", "2027-01-04", "2024-12-30"], weekNumberOf),
    ).toStrictEqual([52, 53, 1, 1]);
  });

  it("gives no ramp without a load of the week before", () => {
    expect(rampOf(200, 220)).toBeCloseTo(10);
    expect(rampOf(null, 220)).toBeNull();
    expect(rampOf(0, 220)).toBeNull();
  });
});

describe("the week card", () => {
  layer(appTest(apiRoutes({ ...planRoutes, "/scheduled-runs": pending })), { buildPerTest: true })(
    "while the week loads",
    (it) => {
      it.effect("shows seven empty days for each week", () =>
        Effect.gen(function* () {
          const play = yield* openPlan;
          const list = Locator.inside(card, HtmlLocator.role("list", { name: "Week" }));
          yield* play.expect(list).toHaveCount(2);
          yield* play
            .expect(Locator.inside(card, Locator.attr("data-state", "loading")))
            .toHaveCount(14);
          yield* play.expect(button("Add")).toBeAbsent();
        }),
      );
    },
  );

  const empty = apiRoutes({
    ...planRoutes,
    "/runs": { status: 200, body: { version: 1, runs: [] } },
  });
  layer(appTest(empty), { buildPerTest: true })("without a run", (it) => {
    it.effect("shows Rest and Add on each day, and asks for the days around it", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(Locator.className("rr-cal-rest")).toHaveCount(14);
        yield* play.expect(inDay("2026-12-21", Locator.text("Rest"))).toExist();
        yield* play.expect(day("2026-12-22")).toHaveAttribute("aria-current", "date");
        yield* play.expect(day("2026-12-23")).toHaveAttribute("data-state", "rest");
        const reads = Arr.filter(sent(empty, "GET"), ({ url }) =>
          Str.endsWith("/scheduled-runs")(url),
        );
        expect(Arr.map(reads, ({ query }) => query)).toStrictEqual([
          "from=2026-12-14&to=2027-01-24",
        ]);
      }),
    );
  });

  const failing = apiRoutes({ ...planRoutes, "/scheduled-runs": [down, weekOf(thursdayRun)] });
  layer(appTest(failing), { buildPerTest: true })("after a failed read", (it) => {
    it.effect("says Week not loaded, and Retry reads it again", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        const alert = Locator.inside(card, HtmlLocator.role("alert"));
        yield* play.expect(alert).toHaveText("Week not loadedRetry");
        yield* play.click(Locator.inside(alert, button("Retry")));
        yield* play.expect(inDay("2026-12-24", button(thursdayRun.workout.name))).toExist();
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });

  const lost = apiRoutes({ ...planRoutes, "/scheduled-runs": [weekOf(thursdayRun), down] });
  layer(appTest(lost), { buildPerTest: true })("that is older than a failed read", (it) => {
    it.effect("keeps the days and stops each change", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        const tempo = inDay("2026-12-24", button(thursdayRun.workout.name));
        yield* play.expect(tempo).toExist();
        yield* TestClock.adjust("2 minutes");
        yield* TestHost.setVisible(false);
        yield* TestHost.setVisible(true);
        yield* play.expect(Locator.inside(card, HtmlLocator.role("alert"))).toHaveText(/Retry/u);
        yield* play.expect(tempo).toHaveAttribute("disabled", "");
        yield* play
          .expect(inDay("2026-12-23", HtmlLocator.role("button")))
          .toHaveAttribute("disabled", "");
      }),
    );
  });

  const noCp = apiRoutes({
    ...planRoutes,
    "/scheduled-runs": {
      status: 200,
      body: {
        version: 1,
        today: "2026-12-22",
        timeZone: "UTC",
        runs: [{ ...thursdayRun, totals: { seconds: 3000, distanceM: 10_000 } }],
      },
    },
  });
  layer(appTest(noCp), { buildPerTest: true })("without a critical power", (it) => {
    it.effect("leaves the planned load empty and links to the settings", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play
          .expect(Locator.inside(card, HtmlLocator.role("link", { name: "No CP" })))
          .toHaveAttribute("href", "/settings");
        expect(numbersOf(play, "2026-12-24")).toStrictEqual(["km", "Load", "10.0", ""]);
      }),
    );
  });

  const full = apiRoutes({
    ...planRoutes,
    "/scheduled-runs": weekOf(
      plannedRun("plan-mon", "2026-12-21", "easy", { status: "done", runId: monday.id }),
      thursdayRun,
      skippedRun,
      saturdayRun,
    ),
  });
  layer(appTest(full), { buildPerTest: true })("with a full week", (it) => {
    it.effect("lines up the planned and the done values, and sums them", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        const review = inDay("2026-12-21", HtmlLocator.role("link"));
        yield* play.expect(review).toHaveAttribute("href", `/runs/${monday.id}`);
        expect(numbersOf(play, "2026-12-21")).toStrictEqual([
          "km",
          "Load",
          "10.0",
          "50",
          "12.3",
          "61",
        ]);
        yield* play.expect(inDay("2026-12-24", Locator.text(sampleRoute.name))).toExist();
        yield* play.expect(inDay("2026-12-25", Locator.tag("s"))).toExist();
        yield* play.expect(inDay("2026-12-25", Locator.text("Skipped"))).toExist();
        const rows = Arr.map(
          play.root.all(Locator.inside(Locator.className("rr-cal-sums"), Locator.tag("tr"))),
          Locator.textOf,
        );
        // Two planned runs are to come, and the skipped run counts for nothing.
        expect(rows).toStrictEqual([
          "TotalThis weekNext week",
          "Planned km30.0",
          "Done km12.3",
          "Planned load151",
          "Done load61",
          "Expected load162",
          "Previous week162",
          "Budget310320",
          "Ramp %",
        ]);
      }),
    );

    it.effect("moves one week at a time and comes back to today", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(button("Today")).toHaveAttribute("disabled", "");
        yield* play.click(button("Next"));
        yield* play.expect(day("2027-01-10")).toExist();
        yield* play.expect(day("2026-12-21")).toBeAbsent();
        yield* play.click(button("Today"));
        yield* play.expect(day("2026-12-21")).toExist();
      }),
    );
  });
});

describe("a week with an estimated load", () => {
  const before = { ...monday, id: "run-before", startedAt: Date.UTC(2026, 11, 14, 7), load: 100 };
  const api = apiRoutes({
    ...planRoutes,
    "/runs": {
      status: 200,
      body: { version: 1, runs: [{ ...monday, loadBasis: "other-source" }, before] },
    },
    "/scheduled-runs": weekOf(thursdayRun),
  });
  layer(appTest(api), { buildPerTest: true })("on Monday", (it) => {
    it.effect("marks the run and each sum that holds it", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(inDay("2026-12-21", cells)).toHaveCount(4);
        expect(numbersOf(play, "2026-12-21")).toStrictEqual([
          "km",
          "Load",
          "12.3",
          "estimated ~61",
        ]);
        const rows = Arr.map(
          play.root.all(Locator.inside(Locator.className("rr-cal-sums"), Locator.tag("tr"))),
          Locator.textOf,
        );
        expect(Arr.drop(rows, 3)).toStrictEqual([
          "Planned load50",
          "Done loadestimated ~61",
          "Expected loadestimated ~111",
          "Previous week100estimated ~111",
          "Budget310320",
          "Ramp %estimated ~+11",
        ]);
      }),
    );
  });
});

describe("a change of the week", () => {
  const saved: SavedWorkout = {
    id: "workout-9",
    workout: { ...workoutOf("reps-threshold"), id: "workout-9", name: "Track night" },
    autoName: false,
    revision: 1,
    updatedAt: 1_797_000_000_000,
    deleted: false,
    changeSeq: 8,
  };
  const added = plannedRun("plan-new", "2026-12-23", "reps-threshold", {
    source: { type: "saved", workoutId: saved.id },
    workout: saved.workout,
    totals: { seconds: 3000, distanceM: 9_440, load: 68.2 },
    routeId: sampleRoute.id,
  });
  const adding = apiRoutes({
    ...planRoutes,
    "/workouts": { status: 200, body: { version: 1, workouts: [saved] } },
    "/scheduled-runs": [weekOf(), weekOf(added)],
    "POST /scheduled-runs/batch": [down, written],
  });
  layer(appTest(adding), { buildPerTest: true })("Add", (it) => {
    it.effect("plans a saved workout with a route, and a retry sends the same run", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.click(inDay("2026-12-23", HtmlLocator.role("button")));
        yield* play.expect(HtmlLocator.label("Date")).toHaveValue("2026-12-23");
        yield* play.change(HtmlLocator.label("Workout"), `saved:${saved.id}`);
        yield* play.change(HtmlLocator.label("Route"), sampleRoute.id);
        yield* play.click(inSheet("Add to week"));
        yield* play
          .expect(Locator.inside(sheet, HtmlLocator.role("alert")))
          .toHaveText("Leveret does not answer.");
        yield* play.click(inSheet("Retry"));
        yield* play.expect(inDay("2026-12-23", button("Track night"))).toExist();
        yield* play.expect(inSheet("Add to week")).toBeAbsent();
        expect(numbersOf(play, "2026-12-23")).toStrictEqual(["km", "Load", "9.4", "68"]);
        const [first, second] = yield* batchesOf(adding);
        expect(second).toStrictEqual(first);
        expect(first).toMatchObject({
          operations: [
            {
              type: "put",
              run: {
                date: "2026-12-23",
                source: { type: "saved", workoutId: saved.id },
                routeId: sampleRoute.id,
                status: "planned",
              },
            },
          ],
        });
      }),
    );
  });

  const changing = apiRoutes({
    ...planRoutes,
    "/scheduled-runs": weekOf(thursdayRun, skippedRun, saturdayRun),
    "POST /scheduled-runs/batch": written,
  });
  const open = (date: string, name: string) =>
    Effect.gen(function* () {
      changing.requests.length = 0;
      const play = yield* openPlan;
      yield* play.click(inDay(date, button(name)));
      return play;
    });
  layer(appTest(changing), { buildPerTest: true })("of a planned run", (it) => {
    it.effect("swaps two planned days in one batch", () =>
      Effect.gen(function* () {
        const play = yield* open("2026-12-24", thursdayRun.workout.name);
        yield* play.expect(inSheet("Save")).toHaveAttribute("disabled", "");
        yield* play.change(HtmlLocator.label("Date"), "2026-12-26");
        yield* play.click(inSheet("Swap"));
        expect(yield* batchesOf(changing)).toStrictEqual([
          {
            operations: [
              {
                type: "put",
                id: "plan-thu",
                run: {
                  date: "2026-12-26",
                  source: thursdayRun.source,
                  routeId: sampleRoute.id,
                  status: "planned",
                  baseRevision: 2,
                },
              },
              {
                type: "put",
                id: "plan-sat",
                run: {
                  date: "2026-12-24",
                  source: saturdayRun.source,
                  status: "planned",
                  baseRevision: 5,
                },
              },
            ],
          },
        ]);
      }),
    );

    it.effect("moves a run to a free day with one operation", () =>
      Effect.gen(function* () {
        const play = yield* open("2026-12-24", thursdayRun.workout.name);
        yield* play.change(HtmlLocator.label("Date"), "2027-03-01");
        yield* play.expect(inSheet("Move")).toHaveAttribute("disabled", "");
        yield* play.change(HtmlLocator.label("Date"), "2026-12-27");
        yield* play.click(inSheet("Move"));
        expect(yield* batchesOf(changing)).toMatchObject([
          { operations: [{ id: "plan-thu", run: { date: "2026-12-27" } }] },
        ]);
      }),
    );

    it.effect("replaces the workout with a template and its values", () =>
      Effect.gen(function* () {
        const play = yield* open("2026-12-26", saturdayRun.workout.name);
        yield* play.change(HtmlLocator.label("Workout"), "template:easy");
        yield* play.type(HtmlLocator.label("Time (min)"), "7");
        yield* play.expect(inSheet("Replace")).toHaveAttribute("disabled", "");
        yield* play.type(HtmlLocator.label("Time (min)"), "60");
        yield* play.click(inSheet("Replace"));
        expect(yield* batchesOf(changing)).toMatchObject([
          {
            operations: [
              {
                id: "plan-sat",
                run: {
                  date: "2026-12-26",
                  source: { type: "template", templateId: "easy", values: { minutes: 60 } },
                },
              },
            ],
          },
        ]);
      }),
    );

    it.effect("skips, restores and removes a run", () =>
      Effect.gen(function* () {
        const play = yield* open("2026-12-26", saturdayRun.workout.name);
        yield* play.click(inSheet("Skip"));
        yield* play.click(inDay("2026-12-25", button(skippedRun.workout.name)));
        yield* play.click(inSheet("Restore"));
        yield* play.click(inDay("2026-12-24", button(thursdayRun.workout.name)));
        yield* play.click(inSheet("Remove"));
        expect(yield* batchesOf(changing)).toMatchObject([
          { operations: [{ type: "put", id: "plan-sat", run: { status: "skipped" } }] },
          { operations: [{ type: "put", id: "plan-fri", run: { status: "planned" } }] },
          { operations: [{ type: "delete", id: "plan-thu", baseRevision: 2 }] },
        ]);
      }),
    );
  });

  const elsewhere = apiRoutes({
    ...planRoutes,
    "/scheduled-runs": [weekOf(thursdayRun), weekOf(saturdayRun)],
    "POST /scheduled-runs/batch": conflict,
  });
  layer(appTest(elsewhere), { buildPerTest: true })("that another device made first", (it) => {
    it.effect("loads the new week and says Changed elsewhere for four seconds", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.click(inDay("2026-12-24", button(thursdayRun.workout.name)));
        yield* play.click(inSheet("Skip"));
        yield* play.expect(changed).toHaveText("Changed elsewhere");
        yield* play.expect(inDay("2026-12-26", button(saturdayRun.workout.name))).toExist();
        yield* play.expect(inDay("2026-12-24", button(thursdayRun.workout.name))).toBeAbsent();
        yield* play.expect(inSheet("Skip")).toBeAbsent();
        yield* TestClock.adjust("4 seconds");
        yield* play.expect(changed).toHaveText("");
      }),
    );
  });
});

describe("the time zone of the runner", () => {
  const travelling = apiRoutes({
    ...planRoutes,
    "PATCH /settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, timeZone: "Asia/Tokyo" } },
    },
  });
  layer(appTest(travelling, "Asia/Tokyo"), { buildPerTest: true })("of another zone", (it) => {
    it.effect("goes to the settings one time", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(day("2026-12-22")).toExist();
        yield* TestClock.adjust("3 minutes");
        expect(yield* bodiesOf(sent(travelling, "PATCH"))).toStrictEqual([
          { timeZone: "Asia/Tokyo" },
        ]);
      }),
    );
  });

  const home = apiRoutes(planRoutes);
  layer(appTest(home), { buildPerTest: true })("of the settings", (it) => {
    it.effect("sends nothing", () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* play.expect(day("2026-12-22")).toExist();
        expect(sent(home, "PATCH")).toStrictEqual([]);
      }),
    );
  });
});
