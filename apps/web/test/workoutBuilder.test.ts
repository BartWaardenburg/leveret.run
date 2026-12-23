/** The workout builder on the page: a workout from scratch, its steps, the focus, the checks and the units. */
import { describe, expect, layer } from "@effect/vitest";
import type { UserSettings } from "@leveret/contract/Settings";
import type { SavedWorkout } from "@leveret/contract/Workouts";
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
import { type ApiFake, apiRoutes, prepareRoutes, sampleSettings, sent } from "./apiFake.ts";
import { type PlanServer, planServer } from "./planFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const label = HtmlLocator.label;
const status = Locator.inside(Locator.className("rr-prep-status"), HtmlLocator.role("status"));
const said = Locator.className("rr-prep-said");
const stepTable = HtmlLocator.role("table", { name: "Workout steps" });
const problem = Locator.className("rr-prep-problem");

const openWorkouts = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
  return play;
});

type Play = Effect.Success<typeof openWorkouts>;

/** Runs a test of the builder with its own server and settings. */
const builderTest = <E>(
  title: string,
  settings: Partial<UserSettings>,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  workouts: ReadonlyArray<SavedWorkout> = [],
): void => {
  const server = planServer([], workouts);
  const api = apiRoutes({
    ...prepareRoutes,
    ...server.routes,
    "/settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, ...settings } },
    },
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(title, () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* test(play, server, api);
      }),
    );
  });
};

/** The kinds of the rows of the step table, from the top. */
const kindsOf = (play: Play): ReadonlyArray<string> =>
  Arr.map(
    play.root.all(Locator.inside(stepTable, Locator.className("rr-prep-row"))),
    (row) => row.attrs?.["data-kind"] ?? "",
  );

/** Starts a new workout with a warm-up, a repeat and a cool-down. */
const buildReps = (play: Play) =>
  Effect.gen(function* () {
    yield* play.click(button("New workout"));
    yield* play.click(button("Add warm-up"));
    yield* play.click(button("Add repeat"));
    yield* play.click(button("Add cool-down"));
  });

describe("a new workout", () => {
  builderTest("is saved with its steps, its name and its family", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.expect(stepTable).toBeAbsent();
      yield* play.expect(button("Add warm-up")).toBeFocused();
      yield* play.expect(button("Schedule")).toHaveAttribute("disabled", "");
      yield* play.click(button("Add warm-up"));
      yield* play.click(button("Add repeat"));
      yield* play.click(button("Add cool-down"));
      yield* play.change(label("Repeats"), "6");
      yield* play.change(label("Work (min)"), "3:00");
      yield* play.change(label("Work up to (% CP)"), "106");
      yield* play.change(label("Work (% CP)"), "103");
      yield* play.expect(label("Workout name")).toHaveValue("6 x 3 min work");
      yield* play.expect(label("Family")).toHaveValue("reps");
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.workouts).toHaveLength(1);
      expect(server.workouts[0]).toMatchObject({
        autoName: true,
        revision: 1,
        workout: {
          name: "6 x 3 min work",
          family: "reps",
          elements: [
            { kind: "warm-up" },
            {
              type: "repeat",
              count: 6,
              steps: [
                {
                  kind: "work",
                  end: { type: "seconds", seconds: 180 },
                  target: { type: "percentCp", lowPct: 103, highPct: 106 },
                },
                { kind: "recovery" },
              ],
            },
            { kind: "cool-down" },
          ],
        },
      });
      expect(server.workouts[0]?.templateId).toBeUndefined();
      yield* play.expect(button("Schedule")).toHaveAttribute("disabled", false);
    }),
  );

  builderTest("does not replace unsaved steps without a question", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      yield* play.click(button("New workout"));
      const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
      yield* play.click(Locator.inside(question, button("Stay")));
      expect(kindsOf(play)).toHaveLength(4);
      yield* play.click(button("New workout"));
      yield* play.click(Locator.inside(question, button("Leave")));
      yield* play.expect(stepTable).toBeAbsent();
    }),
  );

  builderTest("is not sent without a step", {}, (play, _server, api) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Save"));
      yield* play.expect(problem).toHaveText("Add a step");
      yield* play.expect(button("Add warm-up")).toBeFocused();
      expect(sent(api, "PUT")).toHaveLength(0);
      yield* play.click(button("Add work"));
      yield* play.expect(problem).toBeAbsent();
    }),
  );
});

describe("the steps in the table", () => {
  builderTest("are added, copied, moved and removed, and keep the focus", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      expect(kindsOf(play)).toStrictEqual(["warm-up", "work", "recovery", "cool-down"]);
      yield* play.expect(label("Cool-down (min)")).toBeFocused();

      yield* play.click(button("Move cool-down up"));
      expect(kindsOf(play)).toStrictEqual(["warm-up", "cool-down", "work", "recovery"]);
      yield* play.expect(button("Move cool-down up")).toBeFocused();
      yield* play.expect(said).toHaveText("Cool-down moved to 2 of 3");
      yield* play.click(button("Move cool-down up"));
      yield* play.expect(button("Move cool-down up")).toHaveAttribute("disabled", "");
      yield* play.expect(button("Move cool-down down")).toBeFocused();

      yield* play.click(button("Copy repeat"));
      expect(kindsOf(play)).toStrictEqual([
        "cool-down",
        "warm-up",
        "work",
        "recovery",
        "work",
        "recovery",
      ]);
      yield* play.expect(label("Repeats 2")).toBeFocused();
      yield* play.expect(label("Work 2 (min)")).toExist();

      yield* play.click(button("Remove warm-up"));
      yield* play.expect(button("Remove repeat")).toBeFocused();
      yield* play.expect(said).toHaveText("Warm-up removed, 7 rows left");
      yield* play.click(button("Remove repeat 2"));
      yield* play.expect(button("Remove repeat")).toBeFocused();
      yield* play.click(button("Remove repeat"));
      yield* play.click(button("Remove cool-down"));
      yield* play.expect(button("Add warm-up")).toBeFocused();
    }),
  );

  builderTest("change the strip, the totals and the W' check at once", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      const strip = HtmlLocator.role("img", { name: /^15 min warm-up, 5 x 4 min at 98-102% CP/u });
      yield* play.expect(strip).toExist();
      const totals = Locator.className("rr-prep-totals");
      yield* play.expect(totals).toHaveText(/Time55:00/u);
      yield* play.expect(totals).toHaveText(/Load\D*\d/u);
      const verdict = Locator.inside(
        HtmlLocator.role("region", { name: "W' balance" }),
        HtmlLocator.role("status"),
      );
      yield* play.expect(verdict).toHaveText("Feasible");
      yield* play.change(label("Work up to (% CP)"), "150");
      yield* play.change(label("Work (% CP)"), "140");
      yield* play.expect(verdict).toHaveText("Not feasible at Work");
    }),
  );

  builderTest("end on time, on distance or with the lap button", {}, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Add work"));
      yield* play.change(label("Work ends on"), "meters");
      yield* play.change(label("Work (km)"), "1");
      yield* play.expect(label("Workout name")).toHaveValue("1 km easy");
      yield* play.change(label("Work ends on"), "button");
      yield* play.expect(label("Work (km)")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("region", { name: "W' balance" })).toBeAbsent();
    }),
  );

  builderTest("tell each removal and each copy apart for a screen reader", {}, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Add work"));
      yield* play.click(button("Copy work"));
      yield* play.expect(said).toHaveText("Work 2 copied, 2 rows");
      yield* play.click(button("Copy work"));
      yield* play.expect(said).toHaveText("Work 2 copied, 3 rows");
      yield* play.click(button("Remove work"));
      yield* play.expect(said).toHaveText("Work removed, 2 rows left");
      yield* play.click(button("Remove work"));
      yield* play.expect(said).toHaveText("Work removed, 1 row left");
      yield* play.click(button("Remove work"));
      yield* play.expect(said).toHaveText("Work removed, 0 rows left");
    }),
  );

  builderTest("have the colour of the strip for work in watts above the CP", {}, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Add work"));
      yield* play.change(label("Work target"), "watts");
      yield* play.change(label("Work up to (W)"), "400");
      yield* play.change(label("Work (W)"), "380");
      const markers = play.root.all(Locator.inside(stepTable, Locator.tag("i")));
      const looks = Arr.map(markers, ({ attrs }) => attrs?.["style"]);
      expect(looks).toHaveLength(1);
      expect(looks[0]).toContain(palette.deepHeather);
    }),
  );

  builderTest("show the range of the stress case for mixed bands", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      const balance = HtmlLocator.role("region", { name: "W' balance" });
      yield* play.expect(balance).toHaveText(/314 W per rep, 20 W over the band/u);
      yield* play.click(button("Copy work"));
      yield* play.change(label("Work 2 up to (% CP)"), "110");
      yield* play.expect(balance).toHaveText(/314-337 W per rep, 20 W over the band/u);
    }),
  );

  builderTest("have no chart and no W' check outside the limits of the server", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      yield* play.change(label("Repeats"), "100");
      yield* play.expect(problem).toHaveText("A workout has at most 200 steps after the repeats.");
      yield* play.expect(HtmlLocator.role("region", { name: "W' balance" })).toBeAbsent();
      yield* play.expect(HtmlLocator.role("region", { name: "Workout structure" })).toBeAbsent();
      yield* play.change(label("Repeats"), "99");
      yield* play.expect(HtmlLocator.role("region", { name: "Workout structure" })).toExist();
    }),
  );

  builderTest("keep a target that the chosen unit cannot hold", {}, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Add work"));
      yield* play.change(label("Work target"), "watts");
      yield* play.change(label("Work up to (W)"), "1600");
      yield* play.change(label("Work (W)"), "1500");
      yield* play.change(label("Work target"), "percentCp");
      yield* play.expect(problem).toHaveText("Not changed: 10 to 500 % CP");
      yield* play.expect(label("Work target")).toHaveValue("watts");
      yield* play.expect(label("Work (W)")).toHaveValue("1500");
      yield* play.change(label("Work target"), "none");
      yield* play.expect(problem).toBeAbsent();
    }),
  );

  builderTest("go to a repeat from its own buttons", {}, (play) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      yield* play.click(button("Add work to repeat"));
      expect(kindsOf(play)).toStrictEqual(["warm-up", "work", "recovery", "work", "cool-down"]);
      yield* play.expect(label("Work 2 (min)")).toBeFocused();
    }),
  );
});

describe("a wrong value", () => {
  builderTest("shows its limits, stops the save and takes the focus", {}, (play, server, api) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      yield* play.change(label("Repeats"), "0");
      yield* play.expect(problem).toHaveText("1 to 100");
      yield* play.expect(label("Repeats")).toHaveAttribute("aria-invalid", "true");
      yield* play.change(label("Work (% CP)"), "600");
      yield* play.expect(problem).toHaveCount(2);
      yield* play.click(button("Save"));
      yield* play.expect(label("Repeats")).toBeFocused();
      expect(sent(api, "PUT")).toHaveLength(0);
      yield* play.change(label("Repeats"), "4");
      yield* play.change(label("Work (% CP)"), "99");
      yield* play.expect(problem).toBeAbsent();
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.workouts).toHaveLength(1);
    }),
  );

  builderTest("is an empty repeat", {}, (play, _server, api) =>
    Effect.gen(function* () {
      yield* buildReps(play);
      yield* play.click(button("Remove work"));
      yield* play.click(button("Remove recovery"));
      yield* play.expect(button("Add work to repeat")).toBeFocused();
      yield* play.click(button("Save"));
      yield* play.expect(problem).toHaveText("Add a step");
      expect(sent(api, "PUT")).toHaveLength(0);
    }),
  );
});

describe("a reset", () => {
  builderTest("marks the first work step again", {}, (play) =>
    Effect.gen(function* () {
      const marked = Locator.inside(stepTable, HtmlLocator.role("row"));
      const markedKinds = () =>
        Arr.flatMap(play.root.all(marked), ({ attrs }) =>
          attrs?.["data-edited"] === "true" ? [attrs["data-kind"]] : [],
        );
      yield* play.click(button("Copy cool-down"));
      expect(markedKinds()).toStrictEqual(["cool-down"]);
      yield* play.click(button("Reset"));
      expect(markedKinds()).toStrictEqual(["work"]);
    }),
  );
});

describe("the units of the runner", () => {
  builderTest("give a distance and a pace in miles", { distanceUnit: "mi" }, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(button("New workout"));
      yield* play.click(button("Add work"));
      yield* play.change(label("Work ends on"), "meters");
      yield* play.change(label("Work (mi)"), "2");
      yield* play.change(label("Work target"), "paceSecPerKm");
      yield* play.change(label("Work up to (/mi)"), "8:30");
      yield* play.change(label("Work (/mi)"), "8:00");
      yield* play.expect(HtmlLocator.role("img", { name: "2 mi at 8:00-8:30 /mi" })).toExist();
      yield* play.expect(Locator.className("rr-prep-totals")).toHaveText(/Distance mi2\.00/u);
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.workouts[0]?.workout.elements).toMatchObject([
        { end: { type: "meters", meters: 3219 } },
      ]);
    }),
  );

  builderTest(
    "have no watts columns in percent of CP",
    { powerDisplay: "percent_cp", cpMode: "manual", manualCpWatts: 300 },
    (play) =>
      Effect.gen(function* () {
        yield* buildReps(play);
        const heads = Arr.map(
          play.root.all(Locator.inside(stepTable, HtmlLocator.role("columnheader"))),
          Locator.textOf,
        );
        expect(heads).not.toContain("From W");
        yield* play.change(label("Work target"), "watts");
        yield* play.expect(label("Work (W)")).toHaveValue("294");
      }),
  );
});
