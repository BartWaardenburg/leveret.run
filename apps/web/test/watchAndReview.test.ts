import { assert, describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import { App } from "../src/app/App.ts";
import { steadySection } from "../src/app/pages/RunReviewPage.ts";
import { normalizeWatchCode } from "../src/app/pages/WatchPage.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  posted,
  sampleRun,
  sent,
  shortWorkoutRoutes,
  shortWorkoutRun,
  signedInRoutes,
  unauthorized,
  urlsOf,
  watchClaimed,
  watchCodeInvalid,
  watchCodeRateLimited,
  workoutDetail,
  workoutRoutes,
  workoutRun,
} from "./apiFake.ts";
import { chart, chartKey } from "./chartInput.ts";

/** The workout run with a cool-down that the recorder scored on heart rate: a share, no power range. */
const scoredCoolDownDetail: RunDetailDocument = {
  ...workoutDetail,
  stepResults: Arr.map(workoutDetail.stepResults ?? [], (step) =>
    step.kind === "coolDown" ? { ...step, inTargetPct: 70 } : step,
  ),
};

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

const CLAIM_URL = "http://api.test/auth/watch/claim";

describe("the watch pairing page", () => {
  const claimApi = apiRoutes({
    ...signedInRoutes,
    "/auth/watch/claim": [watchClaimed, watchCodeInvalid, watchCodeRateLimited, unauthorized],
  });

  layer(appTest("/watch", claimApi.layer), { buildPerTest: true })("/watch", (it) => {
    it.effect("has one level-one heading, the title of the pairing", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const headings = play.root.all(HtmlLocator.role("heading", { level: 1 }));
        expect(Arr.map(headings, (node) => Locator.textOf(node))).toStrictEqual([
          "Pair your Watch",
        ]);
        yield* play
          .expect(Locator.text("The code works for a few minutes. The Watch makes a new one."))
          .toBeAbsent();
      }),
    );

    it.effect("marks Settings in the sidebar and posts the code in capitals", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        assert.strictEqual(play.root.head().title, "Leveret: Watch");
        // The watch pairing belongs to the settings, so the rail marks Settings.
        const nav = play.root.get(
          Locator.inside(
            HtmlLocator.role("navigation", { name: "Device and settings" }),
            HtmlLocator.role("link", { name: "Settings" }),
          ),
        );
        expect(nav.attrs?.["href"]).toBe("/settings");
        expect(nav.attrs?.["aria-current"]).toBe("page");

        // A pasted code with spaces is longer than six characters before normalization,
        // so the field has no `maxlength` that cuts the paste short.
        const field = play.root.get(HtmlLocator.label("Pairing code"));
        expect(field.attrs?.["maxlength"]).toBeUndefined();
        yield* play.type(HtmlLocator.label("Pairing code"), " ab c 234 ");
        yield* play.click(HtmlLocator.role("button", { name: "Pair watch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Paired: Apple Watch");
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        expect(yield* bodiesOf(posted(claimApi))).toStrictEqual([{ code: "ABC234" }]);
      }),
    );

    it.effect(
      "shows the answer of the API for an invalid code, a rate limit and a lost session",
      () =>
        Effect.gen(function* () {
          const before = posted(claimApi).length;
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const code = HtmlLocator.label("Pairing code");
          const pair = HtmlLocator.role("button", { name: "Pair watch" });

          yield* play.type(code, "XYZ789");
          yield* play.click(pair);
          yield* play.expect(HtmlLocator.role("alert")).toHaveText("Code not valid or expired.");

          yield* play.click(pair);
          yield* play
            .expect(HtmlLocator.role("alert"))
            .toHaveText("Too many attempts. Wait one minute and try again.");

          yield* play.click(pair);
          yield* play.expect(HtmlLocator.role("alert")).toHaveText("Signed out.");
          yield* play.expect(HtmlLocator.role("status")).toBeAbsent();

          expect(urlsOf(Arr.drop(posted(claimApi), before))).toStrictEqual([
            CLAIM_URL,
            CLAIM_URL,
            CLAIM_URL,
          ]);
        }),
    );

    it.effect("refuses a code that is too short or has a character the API never uses", () =>
      Effect.gen(function* () {
        const before = posted(claimApi).length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(HtmlLocator.label("Pairing code"), "AB12");
        yield* play.click(HtmlLocator.role("button", { name: "Pair watch" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Enter the 6 characters that the watch shows.");
        expect(Arr.drop(posted(claimApi), before)).toStrictEqual([]);
      }),
    );
  });

  const pairedApi = apiRoutes({ ...signedInRoutes, "/auth/watch/claim": watchClaimed });
  layer(appTest("/watch", pairedApi.layer), { buildPerTest: true })("after a pairing", (it) => {
    it.effect("replaces the form with the way to the runs and to another pairing", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const code = HtmlLocator.label("Pairing code");
        yield* play.type(code, "ABC234");
        yield* play.click(HtmlLocator.role("button", { name: "Pair watch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Paired: Apple Watch");
        yield* play.expect(code).toBeAbsent();
        const runs = play.root.get(HtmlLocator.role("link", { name: "Go to runs" }));
        expect(runs.attrs?.["href"]).toBe(AppRoute.Runs.href());

        yield* play.click(HtmlLocator.role("button", { name: "Pair another watch" }));
        yield* play.expect(HtmlLocator.role("status")).toBeAbsent();
        expect(play.root.get(code).attrs?.["placeholder"]).toBe("______");
        yield* play.click(HtmlLocator.role("button", { name: "Pair watch" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Enter the 6 characters that the watch shows.");
        const wrong = play.root.get(code).attrs;
        expect(wrong?.["aria-invalid"]).toBe("true");
        expect(wrong?.["aria-describedby"]).toBe("watch-code-error watch-code-hint");
      }),
    );
  });

  it("normalizes a typed code: no spaces or hyphens, capitals, at most 6 characters", () => {
    expect(normalizeWatchCode(" ab c2 34 ")).toBe("ABC234");
    expect(normalizeWatchCode("abcdefgh")).toBe("ABCDEF");
    expect(normalizeWatchCode("")).toBe("");
    expect(normalizeWatchCode("4k2-9p7")).toBe("4K29P7");
    expect(normalizeWatchCode(" 4K2 - 9P7 ")).toBe("4K29P7");
  });
});

describe("the review of a workout run", () => {
  const api = apiRoutes(workoutRoutes);

  layer(appTest(`/runs/${workoutRun.id}`, api.layer), { buildPerTest: true })(
    "/runs/:runId with step results",
    (it) => {
      it.effect(
        "draws the workout strip above the chart and the step lines through all lanes",
        () =>
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
            const strip = play.root.get(
              HtmlLocator.role("img", { name: "Workout strip: 3 steps, 10:00" }),
            );
            expect(
              Arr.map(Locator.all(strip, Locator.tag("rect")), (rect) => rect.attrs?.["data-kind"]),
            ).toStrictEqual(["warmUp", "work", "coolDown"]);
            const chart = play.root.get(
              HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" }),
            );
            const boundaries = Arr.flatMap(Locator.all(chart, Locator.tag("line")), (line) => {
              const value = line.attrs?.["data-boundary"];
              return value === undefined ? [] : [value];
            });
            expect(boundaries).toStrictEqual(["200", "400"]);
          }),
      );

      it.effect("lists the planned and the actual numbers of each step", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const table = play.root.get(HtmlLocator.role("table", { name: "Steps" }));
          expect(
            Arr.map(Locator.all(table, Locator.tag("tr")), (row) => Locator.textOf(row)),
          ).toStrictEqual([
            "StepTimeKmPace /kmPower WTarget 290–310 WOff target WIn %Over %Under %HR bpm",
            "Warm-up3:20 easy3:200.684:54220No target134",
            "Rep 11.00 km @ 290–310 WCut short3:200.684:54300010000145",
            "Cool-downOpen3:200.684:56220No target154",
            "Work total0 of 1 rep3:200.684:54300010000145",
          ]);
          // Only the rep and the work total have a target and a range bar: 300 W is inside 290-310.
          expect(
            Arr.flatMap(Locator.all(table, Locator.tag("svg")), (svg) => {
              const side = svg.attrs?.["data-side"];
              return side === undefined ? [] : [side];
            }),
          ).toStrictEqual(["in", "in"]);
        }),
      );

      it.effect("shows the family field, the time in target and the target band", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const header = play.root.get(Locator.tag("header"));
          expect(header.attrs?.["data-family"]).toBe("reps");
          // The Paper header has no card and no family wash.
          expect(header.attrs?.["style"]).toBeUndefined();
          yield* play
            .expect(HtmlLocator.role("group", { name: "In target" }))
            .toHaveText("In target100 %");
          yield* play.expect(HtmlLocator.role("group", { name: "Legend" })).toExist();
          const strip = play.root.get(
            HtmlLocator.role("img", { name: "Workout strip: 3 steps, 10:00" }),
          );
          expect(
            Arr.map(Locator.all(strip, Locator.tag("text")), (text) => Locator.textOf(text)),
          ).toStrictEqual(["WARM-UP 3:20", "1", "COOL-DOWN 3:20"]);
          const chart = play.root.get(
            HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" }),
          );
          expect(
            Arr.map(
              Locator.all(chart, Locator.attr("data-target")),
              (band) => band.attrs?.["data-target"],
            ),
          ).toStrictEqual(["200"]);
        }),
      );

      it.effect("selects a range on the chart, the only slider, with no list of earlier runs", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          // The Paper review has no start and end sliders under the chart and no earlier runs card.
          yield* play.expect(Locator.attr("type", "range")).toBeAbsent();
          expect(play.root.all(HtmlLocator.role("slider"))).toStrictEqual([play.root.get(chart)]);
          yield* play
            .expect(HtmlLocator.role("heading", { name: "Earlier runs of this kind" }))
            .toBeAbsent();
          // Shift with the arrow keys on the focused chart selects a range.
          yield* play.fire(chart, "keydown", chartKey("Home"));
          yield* play.fire(chart, "keydown", chartKey("End", true));
          yield* play.expect(HtmlLocator.role("button", { name: "Clear" })).toExist();
          yield* play.fire(chart, "keydown", chartKey("Escape"));
          yield* play.expect(HtmlLocator.role("button", { name: "Clear" })).toBeAbsent();
        }),
      );
    },
  );

  layer(
    appTest(
      `/runs/${workoutRun.id}`,
      apiRoutes({
        ...workoutRoutes,
        [`/runs/${workoutRun.id}`]: { status: 200, body: scoredCoolDownDetail },
      }).layer,
    ),
    { buildPerTest: true },
  )("/runs/:runId with a cool-down that the recorder scored on heart rate", (it) => {
    it.effect("shows the stored share of the cool-down and infers no easy step", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const table = play.root.get(HtmlLocator.role("table", { name: "Steps" }));
        const rows = Arr.map(Locator.all(table, Locator.tag("tr")), (row) => Locator.textOf(row));
        // The cool-down has a target that the API does not name: its share, no range bar and no `No target`.
        expect(rows[3]).toBe("Cool-downOpen3:200.684:5622070154");
      }),
    );
  });

  /** The comparison of the workout run with `run_reps_1`, the newest earlier run of its family. */
  const lastOnly = {
    status: 200,
    body: {
      version: 1,
      runId: workoutRun.id,
      sessions: [],
      last: { runId: "run_reps_1" },
      usual: [{ runId: "run_reps_1" }],
    },
  };

  const plainApi = apiRoutes({
    ...workoutRoutes,
    [`/runs/${workoutRun.id}`]: { status: 200, body: { ...workoutDetail, stepResults: [] } },
    [`/runs/${workoutRun.id}/comparison`]: lastOnly,
  });

  layer(appTest(`/runs/${workoutRun.id}`, plainApi.layer), { buildPerTest: true })(
    "/runs/:runId of a family run without steps",
    (it) => {
      it.effect("compares the values of the run list and reads no earlier run detail", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          // The newest earlier run of the family, run_reps_1, has 272 W in the run list.
          const table = play.root.get(HtmlLocator.role("table", { name: "Reps comparison" }));
          const rows = Arr.map(Locator.all(table, Locator.tag("tr")), (row) => ({
            tone: row.attrs?.["data-tone"],
            text: Locator.textOf(row),
          }));
          // One run is no usual value. Equal values are not a change for the worse.
          expect(rows).toStrictEqual([
            { tone: undefined, text: "Measure15 Oct13 OctUsual of 1Change" },
            { tone: "bad", text: "Power W270272-−2" },
            { tone: undefined, text: "Heart rate bpm152152-0" },
            { tone: undefined, text: "Pace /km5:025:02-0:00" },
          ]);
          yield* play
            .expect(HtmlLocator.role("group", { name: "Avg power" }))
            .toHaveText("Avg power270 W");
          expect(
            Arr.filter(urlsOf(sent(plainApi, "GET")), (url) => Str.includes("run_reps_1")(url)),
          ).toStrictEqual([]);
        }),
      );
    },
  );

  const lapApi = apiRoutes({
    ...workoutRoutes,
    [`/runs/${workoutRun.id}/comparison`]: lastOnly,
    [`/runs/${workoutRun.id}`]: {
      status: 200,
      body: {
        ...workoutDetail,
        stepResults: Arr.map(workoutDetail.stepResults ?? [], (step, index) => ({
          ...step,
          name: `Lap ${index + 1}`,
          kind: "work",
          isLap: true,
          plannedDurationSec: null,
          plannedDistanceM: null,
          plannedMinPowerW: null,
          plannedMaxPowerW: null,
          inTargetPct: null,
        })),
      },
    },
  });

  layer(appTest(`/runs/${workoutRun.id}`, lapApi.layer), { buildPerTest: true })(
    "/runs/:runId of a family run with laps",
    (it) => {
      it.effect("shows the laps as laps and keeps the comparison of a run without steps", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.role("table", { name: "Reps comparison" })).toHaveCount(1);
          yield* play
            .expect(HtmlLocator.role("group", { name: "Avg power" }))
            .toHaveText("Avg power270 W");
          const table = play.root.get(HtmlLocator.role("table", { name: "Laps" }));
          const rows = Arr.map(Locator.all(table, Locator.tag("tr")), (row) => Locator.textOf(row));
          expect(rows[0]).toBe("LapTimeKmPace /kmPower WHR bpm");
          expect(Str.startsWith("Lap 1")(rows[1] ?? "")).toBe(true);
          expect(rows).toHaveLength((workoutDetail.stepResults ?? []).length + 1);
        }),
      );
    },
  );

  // The rep with its full distance, so the averages of the two runs compare.
  const fullSteps = Arr.map(workoutDetail.stepResults ?? [], (step) => ({
    ...step,
    plannedDistanceM: step.kind === "work" ? step.actualDistanceM : null,
  }));
  const equalApi = apiRoutes({
    ...workoutRoutes,
    [`/runs/${workoutRun.id}`]: { status: 200, body: { ...workoutDetail, stepResults: fullSteps } },
    [`/runs/${workoutRun.id}/comparison`]: {
      status: 200,
      body: {
        ...lastOnly.body,
        sessions: [
          {
            runId: "run_reps_1",
            plannedStepIndexes: [1],
            steps: Arr.filter(fullSteps, (step) => step.kind === "work"),
          },
        ],
      },
    },
  });

  layer(appTest(`/runs/${workoutRun.id}`, equalApi.layer), { buildPerTest: true })(
    "/runs/:runId of a workout with the values of the earlier run",
    (it) => {
      it.effect("gives an equal value no tone", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const cell = HtmlLocator.role("group", { name: "Work heart rate" });
          yield* play.expect(cell).toHaveText(/±0 bpm vs 13 Oct$/u);
          for (const name of ["In target", "Work power", "Work heart rate"]) {
            const group = play.root.get(HtmlLocator.role("group", { name }));
            expect(Locator.all(group, Locator.attr("data-tone"))).toStrictEqual([]);
          }
          const reps = play.root.get(HtmlLocator.role("table", { name: "Rep power in W" }));
          expect(Locator.all(reps, Locator.attr("data-tone"))).toStrictEqual([]);
        }),
      );
    },
  );

  layer(appTest(`/runs/${shortWorkoutRun.id}`, apiRoutes(shortWorkoutRoutes).layer), {
    buildPerTest: true,
  })("/runs/:runId with four samples and two steps of 2 s", (it) => {
    it.effect("puts the edge between the strip blocks at the x of the chart step line", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = play.root.get(
          HtmlLocator.role("img", { name: "Workout strip: 2 steps, 0:04" }),
        );
        const offsets = Arr.flatMap(play.root.all(Locator.tag("div")), (div) => {
          const value = div.attrs?.["data-strip-offset"];
          return value === undefined ? [] : [Number(value)];
        });
        expect(offsets).toStrictEqual([60]);
        const [first, second] = Arr.map(Locator.all(strip, Locator.tag("rect")), (rect) => ({
          x: Number(rect.attrs?.["x"]),
          width: Number(rect.attrs?.["width"]),
        }));
        assert.isDefined(first);
        assert.isDefined(second);
        // The edge between two blocks is the middle of the gap between them.
        const stripEdge = (offsets[0] ?? 0) + (first.x + first.width + second.x) / 2;

        const chart = play.root.get(
          HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" }),
        );
        const lines = Arr.filter(
          Locator.all(chart, Locator.tag("line")),
          (line) => line.attrs?.["data-boundary"] !== undefined,
        );
        expect(Arr.map(lines, (line) => line.attrs?.["data-boundary"])).toStrictEqual(["2"]);
        const chartX = Number(lines[0]?.attrs?.["x1"]);
        expect(chartX).toBe(674);
        expect(stripEdge).toBeCloseTo(chartX, 6);
      }),
    );
  });

  layer(appTest(`/runs/${sampleRun.id}`, apiRoutes(signedInRoutes).layer), {
    buildPerTest: true,
  })("/runs/:runId of a FIT import", (it) => {
    it.effect("shows no strip, no steps and no earlier runs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" }))
          .toExist();
        yield* play.expect(HtmlLocator.role("table", { name: "Steps" })).toBeAbsent();
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Earlier runs of this kind" }))
          .toBeAbsent();
        const labels = Arr.map(play.root.all(Locator.tag("svg")), (svg) =>
          String(svg.attrs?.["aria-label"] ?? ""),
        );
        assert.isFalse(Arr.some(labels, (label) => Str.startsWith("Workout strip")(label)));
        assert.isTrue(Arr.some(labels, (label) => Str.startsWith("Samples")(label)));
      }),
    );
  });
});

describe("the steady section of a run", () => {
  /** A step from `start` up to, but not including, `end`. */
  const step = (
    stepIndex: number,
    kind: RunStepResult["kind"],
    start: number,
    end: number,
  ): RunStepResult => ({
    stepIndex,
    name: kind,
    kind,
    startedAtSec: start,
    endedAtSec: end,
    actualDurationSec: end - start,
    actualDistanceM: end - start,
    averagePowerW: 250,
    averageHeartRateBpm: 150,
    averageSpeedMps: 3,
    plannedDurationSec: null,
    plannedDistanceM: null,
    plannedMinPowerW: null,
    plannedMaxPowerW: null,
    inTargetPct: null,
  });

  /** A run of `seconds` samples with power and heart rate at each second. */
  const detail = (seconds: number): RunDetailDocument => ({
    version: 1,
    run: sampleRun,
    columns: {
      elapsedSec: Arr.makeBy(seconds, (index) => index),
      powerW: Arr.makeBy(seconds, (index) => 250 + (index % 7)),
      heartRateBpm: Arr.makeBy(seconds, (index) => 140 + index / 100),
      speedMps: Arr.makeBy(seconds, () => 3),
      cadenceSpm: Arr.makeBy(seconds, () => 178),
      altitudeM: Arr.makeBy(seconds, () => null),
      distanceM: Arr.makeBy(seconds, (index) => index * 3),
      lat: Arr.makeBy(seconds, () => null),
      lon: Arr.makeBy(seconds, () => null),
    },
  });

  it("does not count the first second of the cool-down as work", () => {
    const steps = [step(0, "work", 0, 599), step(1, "coolDown", 599, 900)];
    expect(steadySection(detail(900), steps)).toBeNull();
  });

  it("reads the decoupling of 600 seconds of work", () => {
    const steps = [step(0, "work", 0, 600), step(1, "coolDown", 600, 900)];
    expect(steadySection(detail(900), steps)?.name).toBe("Steady reps");
  });

  it("reads a run with laps as one steady run", () => {
    const laps = [step(0, "work", 0, 300), step(1, "work", 300, 900)];
    const marked = Arr.map(laps, (lap) => ({ ...lap, isLap: true }));
    expect(steadySection(detail(900), marked)?.name).toBe("Steady run");
    expect(steadySection(detail(900), marked)).toStrictEqual(steadySection(detail(900), []));
  });
});
