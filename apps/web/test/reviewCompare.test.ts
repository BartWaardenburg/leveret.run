/** The comparison of a run in its review: the plan, the equal sessions, the family and the weather. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { RunDetailDocument, RunSummary } from "@leveret/contract/Runs";
import type { WorkoutStepTarget } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { familyComparison } from "../src/app/pages/review/familyTable.ts";
import { leftPlan, plannedSteps, repCount, stepGroups } from "../src/app/pages/review/planSteps.ts";
import {
  earlierSessions,
  hasSameReps,
  sessionOf,
  shownSession,
  targetText,
} from "../src/app/pages/review/sessions.ts";
import { reviewSteps } from "../src/app/pages/review/steps.ts";
import { offTargetText } from "../src/app/pages/review/stepsTable.ts";
import { tempIn, weatherText, windIn } from "../src/app/pages/review/weather.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, signedInRoutes } from "./apiFake.ts";
import { chartHost } from "./chartInput.ts";
import {
  comparisonOf,
  detailOf,
  familyRun,
  repsWorkout,
  resultsOf,
  weatherOf,
  workIndexes,
} from "./compareFake.ts";

const FIVE = repsWorkout(5, 240);
const NOW = familyRun("run_now", 0);

/** The run with `steps` of the 11 steps of `FIVE`. The first rep is step 1, and the third is step 5. */
const fiveOf = (done: Parameters<typeof resultsOf>[1] = {}) =>
  detailOf(NOW, FIVE, resultsOf(FIVE, done));

const planOf = (detail: RunDetailDocument) => plannedSteps(detail, reviewSteps(detail));

const statesOf = (detail: RunDetailDocument) => Arr.map(planOf(detail), ({ state }) => state);

describe("the plan of a run with what the runner did", () => {
  it("reads a full run as its plan", () => {
    const plan = planOf(fiveOf());
    expect(repCount(plan)).toStrictEqual({ done: 5, planned: 5 });
    expect(leftPlan(plan)).toBe(false);
  });

  it("keeps the reps that a stopped run did not start", () => {
    const plan = planOf(fiveOf({ steps: 6 }));
    expect(repCount(plan)).toStrictEqual({ done: 3, planned: 5 });
    expect(leftPlan(plan)).toBe(true);
    const fourth = plan[7];
    expect(fourth?.state).toBe("not-done");
    expect(fourth?.step.name).toBe("Rep 4 / 5");
    expect(fourth?.step.averagePowerW).toBeNull();
  });

  it("reads a rep that the lap button ended below 90% as cut short", () => {
    expect(statesOf(fiveOf({ steps: 6, lastSeconds: 215 }))[5]).toBe("cut-short");
    expect(statesOf(fiveOf({ steps: 6, lastSeconds: 216 }))[5]).toBe("done");
  });

  it("tells a rep that the trim removed from a rep that the runner did not do", () => {
    // The fifth rep is from 1740 s to 1980 s.
    const cut = { ...fiveOf(), trim: { startSec: 0, endSec: 1800 } };
    expect(statesOf(cut)[9]).toBe("trimmed");
    expect(statesOf(cut)[10]).toBe("trimmed");
    const removed = { ...fiveOf({ steps: 10 }), trim: { startSec: 0, endSec: 1700 } };
    expect(statesOf(removed)[9]).toBe("trimmed");
    expect(statesOf(removed)[10]).toBe("not-done");
  });

  it("does not count a shorter recovery as a left plan", () => {
    const short = Arr.map(resultsOf(FIVE), (step) =>
      step.kind === "recovery" ? { ...step, actualDurationSec: 30 } : step,
    );
    expect(leftPlan(planOf(detailOf(NOW, FIVE, short)))).toBe(false);
  });

  it("reads only the recorded steps without a scheduled run", () => {
    const plan = planOf(detailOf(NOW, null, resultsOf(FIVE, { steps: 6 })));
    expect(plan).toHaveLength(6);
    expect(leftPlan(plan)).toBe(false);
  });
});

describe("the groups of the steps table", () => {
  const groupsOf = (detail: RunDetailDocument) =>
    Arr.map(stepGroups(planOf(detail)), (group) =>
      group._tag === "step" ? group.item.step.name : group.reps.length,
    );

  it("shows each rep up to 8 reps", () => {
    const eight = repsWorkout(8, 60);
    expect(groupsOf(detailOf(NOW, eight, resultsOf(eight)))).toHaveLength(10);
  });

  it("puts 9 equal reps in one set, also when the last ones are not done", () => {
    const nine = repsWorkout(9, 60);
    expect(groupsOf(detailOf(NOW, nine, resultsOf(nine)))).toStrictEqual([
      "Warm-up",
      9,
      "Cool-down",
    ]);
    expect(groupsOf(detailOf(NOW, nine, resultsOf(nine, { steps: 8 })))).toStrictEqual([
      "Warm-up",
      9,
      "Cool-down",
    ]);
  });

  it("starts a set after a longer recovery and at another length, and keeps one rep a step", () => {
    const ten = repsWorkout(10, 60);
    // Index 10 is the recovery after the fifth rep, and index 19 is the last rep.
    const changed = {
      ...ten,
      elements: Arr.map(ten.elements, (element, index) =>
        element.type === "step" && (index === 10 || index === 19)
          ? { ...element, end: { type: "seconds" as const, seconds: 300 } }
          : element,
      ),
    };
    expect(groupsOf(detailOf(NOW, changed, resultsOf(changed)))).toStrictEqual([
      "Warm-up",
      5,
      4,
      "Rep 10 / 10",
      "Cool-down",
    ]);
  });
});

describe("the sets of a plan whose target changes", () => {
  const ten = repsWorkout(10, 60);
  const targets: ReadonlyArray<WorkoutStepTarget> = [
    { type: "watts", minWatts: 300, maxWatts: 320 },
    { type: "paceSecPerKm", minSecondsPerKm: 240, maxSecondsPerKm: 250 },
    { type: "heartRateBpm", minBpm: 160, maxBpm: 170 },
    { type: "none" },
  ];
  for (const target of targets) {
    it(`starts a set at the change to ${target.type}, also when the runner stopped before it`, () => {
      // Index 11 is the sixth rep.
      const changed = {
        ...ten,
        elements: Arr.map(ten.elements, (element, index) =>
          element.type === "step" && element.kind === "work" && index >= 11
            ? { ...element, target }
            : element,
        ),
      };
      const groups = stepGroups(planOf(detailOf(NOW, changed, resultsOf(changed, { steps: 10 }))));
      expect(
        Arr.map(groups, (group) => (group._tag === "set" ? group.reps.length : "step")),
      ).toStrictEqual(["step", 5, 5, "step"]);
    });
  }
});

describe("the distance of a power from its target", () => {
  const range = { min: 280, max: 300 };
  it("counts from the nearest edge, on the shown whole numbers", () => {
    expect(offTargetText(300.4, range)).toBe("0");
    expect(offTargetText(300.6, range)).toBe("+1");
    expect(offTargetText(272, range)).toBe("\u22128");
    expect(offTargetText(280, range)).toBe("0");
    expect(offTargetText(null, range)).toBe("");
    expect(offTargetText(290, null)).toBe("");
  });
});

describe("the sessions that compare", () => {
  const indexes = workIndexes(FIVE);
  const planned = Arr.map(indexes, (stepIndex) => ({ stepIndex, state: null }));
  const works = (done: Parameters<typeof resultsOf>[1]) =>
    Arr.filter(resultsOf(FIVE, done), ({ kind }) => kind === "work");

  it("reads the reps of the plan and the averages of the done reps", () => {
    const session = sessionOf(NOW, planned, works({ steps: 6 }), "W");
    expect(Arr.map(session.reps, ({ power }) => power)).toStrictEqual([290, 291, 292, null, null]);
    expect(session.doneCount).toBe(3);
    expect(session.power).toBeCloseTo(291, 6);
    expect(session.efficiency).toBeCloseTo(291 / 161, 6);
    expect(session.paceSecPerKm).toBeCloseTo(250, 6);
  });

  it("gives each run the critical power of its own day", () => {
    const old = familyRun("run_old", 60, { cpWatts: 250 });
    const [before] = earlierSessions(
      [{ runId: old.id, plannedStepIndexes: indexes, steps: works({ power: 250 }) }],
      [NOW, old],
      "% CP",
    );
    expect(before?.reps[0]?.power).toBeCloseTo(100, 6);
    expect(shownSession(fiveOf(), resultsOf(FIVE), "% CP").reps[0]?.power).toBeCloseTo(100, 6);
  });

  it("leaves out a run that the run list does not hold", () => {
    expect(
      earlierSessions([{ runId: "gone", plannedStepIndexes: indexes, steps: [] }], [NOW], "W"),
    ).toStrictEqual([]);
  });

  it("compares the averages only of runs with the same done reps", () => {
    const full = sessionOf(NOW, planned, works({}), "W");
    const stopped = sessionOf(NOW, planned, works({ steps: 6 }), "W");
    expect(hasSameReps(full, full)).toBe(true);
    expect(hasSameReps(full, stopped)).toBe(false);
  });

  it("does not count a rep that is cut short, and does not compare its averages", () => {
    const cut = sessionOf(NOW, planned, works({ steps: 8, lastSeconds: 130 }), "W");
    expect(Arr.map(cut.reps, ({ state }) => state)).toStrictEqual([
      "done",
      "done",
      "done",
      "cut-short",
      "not-done",
    ]);
    expect(cut.doneCount).toBe(3);
    expect(hasSameReps(cut, cut)).toBe(false);
  });

  it("reads a rep that the trim cuts as the plan does, and does not compare its averages", () => {
    const old = shownSession(fiveOf(), resultsOf(FIVE), "W");
    for (const workout of [FIVE, null]) {
      // The fifth rep is from 1740 s to 1980 s, so the trim keeps 160 s of its 240 s.
      const cut = {
        ...detailOf(NOW, workout, resultsOf(FIVE)),
        trim: { startSec: 0, endSec: 1900 },
      };
      const session = shownSession(cut, reviewSteps(cut), "W");
      expect(session.reps[4]?.state).toBe("trimmed");
      expect(session.doneCount).toBe(4);
      expect(hasSameReps(session, old)).toBe(false);
    }
  });

  it("names one target, different targets and no target", () => {
    const steps = works({});
    const session = (change: (index: number) => number | null) =>
      sessionOf(
        NOW,
        planned,
        Arr.map(steps, (step, index) => ({ ...step, plannedMaxPowerW: change(index) })),
        "W",
      );
    expect(targetText(session(() => 300))).toBe("280\u2013300");
    expect(targetText(session((index) => 300 + index))).toBe("Mixed");
    expect(targetText(session(() => null))).toBe("-");
  });
});

describe("the comparison per family", () => {
  const units = { distance: "km", temp: "c" } as const;
  const compare = (
    run: RunSummary,
    others: ReadonlyArray<RunSummary>,
    change: Partial<RunDetailDocument> = {},
  ) => {
    const detail = { ...detailOf(run, null, []), ...change, run };
    return familyComparison({
      comparison: comparisonOf(run.id, {
        ...(others[0] === undefined ? {} : { last: { runId: others[0].id } }),
        usual: Arr.map(others, ({ id }) => ({ runId: id })),
      }),
      detail,
      runs: [run, ...others],
      steps: detail.stepResults ?? [],
      units,
    });
  };
  const rowOf = (result: ReturnType<typeof compare>, key: string) =>
    Arr.filter(result?.rows ?? [], (row) => row.key === key)[0];
  const easy = (id: string, days: number, change: Partial<RunSummary> = {}) =>
    familyRun(id, days, { family: "easy", averagePowerW: 210, ...change });

  it("shows this run, the last run and the median of the usual runs", () => {
    const result = compare(easy("now", 0, { averagePowerW: 215 }), [
      easy("a", 2, { averagePowerW: 212 }),
      easy("b", 5, { averagePowerW: 208 }),
      easy("c", 9, { averagePowerW: 220 }),
    ]);
    expect(rowOf(result, "power")).toStrictEqual({
      key: "power",
      name: "Power W",
      now: "215",
      last: "212",
      usual: "212",
      usualCount: 3,
      change: "+3",
      // More power is not better in an easy run.
      tone: undefined,
    });
    expect(rowOf(result, "cpShare")?.now).toBe("74");
  });

  it("shows a missing value as missing and gives no usual value below 3 runs", () => {
    const result = compare(easy("now", 0), [
      easy("a", 2, { averageHeartRateBpm: null }),
      easy("b", 5),
    ]);
    const heartRate = rowOf(result, "heartRate");
    expect(heartRate?.last).toBe("-");
    expect(heartRate?.change).toBe("-");
    expect(heartRate?.usual).toBe("-");
    expect(heartRate?.usualCount).toBe(1);
  });

  it("shows no whole-run values beside the work steps of the last run", () => {
    const run = familyRun("now", 0);
    const work = {
      durationSec: 1200,
      distanceM: 5000,
      averagePowerW: 290,
      averageHeartRateBpm: 160,
    };
    const result = familyComparison({
      comparison: comparisonOf(run.id, { last: { runId: "a", work }, usual: [] }),
      detail: { ...detailOf(run, null, []), run },
      runs: [run, familyRun("a", 7)],
      steps: [],
      units,
    });
    expect(rowOf(result, "power")).toMatchObject({ now: "-", last: "290", change: "-" });
    expect(rowOf(result, "pace")).toMatchObject({ now: "-", last: "4:00", change: "-" });
  });

  it("gives a direction to effort only in a hard kind", () => {
    const race = (id: string, days: number, durationSec: number) =>
      familyRun(id, days, { isRace: true, durationSec, averagePowerW: 300 - days });
    const result = compare(race("now", 0, 2400), [race("a", 10, 2430)]);
    expect(result?.kind).toBe("race");
    expect(rowOf(result, "raceTime")).toMatchObject({ change: "\u22120:30", tone: "good" });
    expect(rowOf(result, "power")).toMatchObject({ change: "+10", tone: "good" });
  });

  it("shows the halves of a long run and no temperature without weather", () => {
    const result = compare(
      familyRun("now", 0, { family: "long" }),
      [familyRun("a", 7, { family: "long" })],
      { columns: detailOf(NOW, FIVE, resultsOf(FIVE)).columns },
    );
    expect(rowOf(result, "firstHalf")?.now).toBe("1.93");
    expect(rowOf(result, "secondHalf")?.now).toBe("1.93");
    expect(rowOf(result, "firstHalf")?.last).toBe("-");
    expect(rowOf(result, "temperature")).toBeUndefined();
    expect(result?.hasWeather).toBe(false);
  });

  it("shows the temperature without a direction", () => {
    const result = compare(
      easy("now", 0, { weather: weatherOf(24, { humidity: 0.4, windKph: 8 }) }),
      [easy("a", 2, { weather: weatherOf(11) })],
    );
    expect(rowOf(result, "temperature")).toMatchObject({
      now: "24",
      last: "11",
      change: "+13",
      tone: undefined,
    });
    expect(rowOf(result, "humidity")).toMatchObject({ now: "40", last: "-", change: "-" });
  });

  it("has nothing for a run without a family", () => {
    const { family: _, ...run } = familyRun("now", 0);
    expect(compare(run, [])).toBeNull();
  });
});

describe("the weather of a run", () => {
  it("converts to the units of the runner and leaves out a missing value", () => {
    expect(tempIn(20, "f")).toBe(68);
    expect(tempIn(null, "f")).toBeNull();
    expect(windIn(16.09344, "mi")).toBeCloseTo(10, 6);
    expect(weatherText(weatherOf(11.4, { humidity: 0.82, windKph: 14 }), "c", "km")).toBe(
      "11 °C, humidity 82%, wind 14 km/h",
    );
    expect(weatherText(weatherOf(0), "f", "mi")).toBe("32 °F");
  });
});

/** The review of `detail` with a comparison and the runs of the run list. */
const pageOf = (
  detail: RunDetailDocument,
  comparison: Parameters<typeof comparisonOf>[1],
  others: ReadonlyArray<RunSummary>,
): ApiFake =>
  apiRoutes({
    ...signedInRoutes,
    "/runs": { status: 200, body: { version: 1, runs: [detail.run, ...others] } },
    [`/runs/${detail.run.id}`]: { status: 200, body: detail },
    [`/runs/${detail.run.id}/comparison`]: {
      status: 200,
      body: comparisonOf(detail.run.id, comparison),
    },
  });

const appTest = (api: ApiFake) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: `/runs/${NOW.id}` }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

const open = HtmlPlay.make(App, Router.props(AppRoute));

const table = (name: string) => HtmlLocator.role("table", { name });

const rowTexts = (play: Effect.Success<typeof open>, name: string): ReadonlyArray<string> =>
  Arr.map(Locator.all(play.root.get(table(name)), Locator.tag("tr")), (row) =>
    Arr.join(
      Arr.map(
        Arr.filter(Locator.elements(row), (cell) => cell.tag === "th" || cell.tag === "td"),
        Locator.textOf,
      ),
      " | ",
    ),
  );

const OLD = familyRun("run_old", 14);
const OLDER = familyRun("run_older", 28);
const workSteps = (done: Parameters<typeof resultsOf>[1]) =>
  Arr.filter(resultsOf(FIVE, done), ({ kind }) => kind === "work");
const equal = (runId: string, done: Parameters<typeof resultsOf>[1]) => ({
  runId,
  plannedStepIndexes: workIndexes(FIVE),
  steps: workSteps(done),
});

describe("the review of a run with equal sessions", () => {
  const api = pageOf(
    fiveOf({ power: 294 }),
    { sessions: [equal(OLD.id, { power: 290 }), equal(OLDER.id, { power: 285 })] },
    [OLD, OLDER],
  );
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("compares the reps with the newest one and the averages with each one", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table("Rep power in W")).toExist();
        const reps = rowTexts(play, "Rep power in W");
        expect(reps[1]).toContain("Rep 1 | 294 | 290 | +4");
        expect(reps[6]).toContain("Average | 296 | 292 | +4");
        expect(reps[7]).toContain("Target | 280\u2013300 | 280\u2013300");
        const sessions = rowTexts(play, "Averages of the reps");
        expect(sessions).toHaveLength(5);
        expect(sessions[4]).toContain("Since 17 Sep");
        expect(sessions[4]).toContain("+9");
        expect(rowTexts(play, "Rep power W")[1]).toBe("Rep 1 / 5 | 294 | 290 | 285");
        yield* play.expect(table("Reps comparison")).toBeAbsent();
      }),
    );
  });
});

describe("the review of a run that left its plan", () => {
  const api = pageOf(fiveOf({ steps: 6 }), { sessions: [equal(OLD.id, {})] }, [OLD]);
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("shows the done reps, both strips, and a row for each rep that is not done", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(Locator.className("rr-rv-done")).toHaveText("Done3 of 5 reps");
        const strips = play.root.all(Locator.attr("data-strip"));
        expect(Arr.map(strips, (strip) => strip.attrs?.["data-strip"])).toStrictEqual([
          "Planned",
          "Done",
        ]);
        const steps = rowTexts(play, "Steps");
        expect(steps[0]).toContain("In % | Over % | Under %");
        expect(Arr.filter(Arr.drop(steps, 1), Str.includes("%"))).toStrictEqual([]);
        expect(steps[5]).toBe("Rep 4 / 54:00Not done | - | - | - | - |  |  |  |  |  | -");
        expect(steps[8]).toContain("Work total3 of 5 reps | 12:00");
        // The averages are of different reps, so they have no change.
        expect(Locator.textOf(play.root.get(Locator.className("rr-rv-grid")))).not.toContain("vs");
        expect(rowTexts(play, "Rep power in W")[6]).toContain("Average | 291 | 292 | -");
        expect(rowTexts(play, "Planned and done table")[1]).toBe("Reps | 5 | 3 | \u22122");
        // The page shows the plan, so the header does not repeat it.
        yield* play.expect(Locator.attr("data-cell", "plan")).toBeAbsent();
      }),
    );
  });
});

describe("the review of a run with many reps", () => {
  const twelve = repsWorkout(12, 60);
  const api = pageOf(detailOf(NOW, twelve, resultsOf(twelve)), {}, []);
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("opens and closes a set with its button", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const button = HtmlLocator.role("button", { name: /12 reps/u });
        yield* play.expect(button).toExist();
        expect(rowTexts(play, "Steps")).toHaveLength(5);
        yield* play.click(button);
        expect(play.root.get(button).attrs?.["aria-expanded"]).toBe("true");
        expect(rowTexts(play, "Steps")).toHaveLength(17);
        yield* play.click(button);
        expect(rowTexts(play, "Steps")).toHaveLength(5);
      }),
    );
  });
});

describe("the review of a run with weather and no equal session", () => {
  const run = { ...NOW, weather: weatherOf(21, { humidity: 0.5, windKph: 10 }) };
  const api = pageOf(
    { ...fiveOf(), run },
    { last: { runId: OLD.id }, usual: [{ runId: OLD.id }] },
    [OLD],
  );
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("shows the family comparison and credits the weather", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(table("Reps comparison")).toExist();
        yield* play.expect(table("Rep power in W")).toBeAbsent();
        yield* play
          .expect(Locator.className("rr-rv-weather"))
          .toHaveText(/21 °C, humidity 50%, wind 10 km\/h\s*Apple Weather/u);
        yield* play.expect(HtmlLocator.role("link", { name: "Data sources" })).toHaveCount(2);
      }),
    );
  });
});

describe("the review of a run without weather beside an equal session with weather", () => {
  const warm = { ...OLD, weather: weatherOf(21) };
  const api = pageOf(fiveOf(), { sessions: [equal(OLD.id, {})] }, [warm]);
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("credits the temperature of the similar sessions", () =>
      Effect.gen(function* () {
        const play = yield* open;
        expect(rowTexts(play, "Averages of the reps")[0]).toContain("\u00b0C");
        yield* play
          .expect(HtmlLocator.role("region", { name: "Similar sessions" }))
          .toHaveText(/Apple Weather Data sources/u);
      }),
    );
  });
});

describe("the review of a run after a failed comparison", () => {
  const api = apiRoutes({
    ...signedInRoutes,
    "/runs": { status: 200, body: { version: 1, runs: [NOW] } },
    [`/runs/${NOW.id}`]: { status: 200, body: fiveOf() },
    [`/runs/${NOW.id}/comparison`]: { status: 503, body: {} },
  });
  layer(appTest(api), { buildPerTest: true })("the page", (it) => {
    it.effect("says that the comparison is missing and shows the run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play
          .expect(HtmlLocator.role("region", { name: "Comparison" }))
          .toHaveText("Comparison not loaded");
        yield* play.expect(table("Steps")).toExist();
      }),
    );
  });
});
