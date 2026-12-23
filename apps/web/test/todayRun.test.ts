/** The runs of a day, the last time of a workout, and the rows of its steps. */
import { describe, expect, it } from "@effect/vitest";
import type { PreparedStep } from "@leveret/contract/PreparedRun";
import type { RunStepResult } from "@leveret/contract/Runs";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import { rangeWithUnit, stepRows, stepsLine, workRow } from "../src/app/stepRows.ts";
import { lastTimeOf, runsOfDay, workResultOf } from "../src/app/todayRun.ts";
import { sampleRun } from "./apiFake.ts";
import { plannedRun, workoutOf } from "./planFake.ts";

const TODAY = "2026-12-22";
const reps = "reps-threshold";
const done = (id: string, date: string, change: Partial<ScheduledRun> = {}): ScheduledRun =>
  plannedRun(id, date, reps, { status: "done", runId: `run-${id}`, ...change });

describe("runsOfDay", () => {
  it("joins a plan with its recorded run and keeps a run without a plan", () => {
    const own = { ...sampleRun, id: "run-own", localDate: TODAY };
    const linked = { ...sampleRun, id: "run-a", localDate: TODAY };
    expect(
      Arr.map(
        runsOfDay(TODAY, [done("a", TODAY), plannedRun("b", TODAY, "easy")], [own, linked]),
        ({ key, runId }) => [key, runId],
      ),
    ).toStrictEqual([
      ["a", "run-a"],
      ["b", null],
      ["run-own", "run-own"],
    ]);
  });

  it("leaves out a skipped run and another day", () => {
    const skipped = plannedRun("a", TODAY, "easy", { status: "skipped" });
    expect(runsOfDay(TODAY, [skipped, plannedRun("b", "2026-12-23", "easy")], [])).toStrictEqual(
      [],
    );
  });
});

describe("lastTimeOf", () => {
  const today = plannedRun("now", TODAY, reps);

  it("is the newest earlier done run of the same workout", () => {
    const earlier = [
      done("old", "2026-11-01"),
      done("new", "2026-12-11"),
      done("mid", "2026-12-01"),
    ];
    expect(lastTimeOf(today, earlier)?.id).toBe("new");
  });

  it("ignores other targets and not other steps", () => {
    const base = workoutOf(reps);
    const withTarget = {
      ...base,
      elements: Arr.map(base.elements, (element) =>
        element.type === "step"
          ? { ...element, target: { type: "percentCp" as const, lowPct: 60, highPct: 61 } }
          : element,
      ),
    };
    const shorter = { ...base, elements: Arr.drop(base.elements, 1) };
    expect(lastTimeOf(today, [done("a", "2026-12-11", { workout: withTarget })])?.id).toBe("a");
    expect(lastTimeOf(today, [done("a", "2026-12-11", { workout: shorter })])).toBeNull();
  });

  it("ignores a plan that is not done, another template and a later day", () => {
    expect(
      lastTimeOf(today, [
        plannedRun("a", "2026-12-11", reps),
        done("b", "2026-12-11", { source: { type: "template", templateId: "tempo", values: {} } }),
        done("c", TODAY),
      ]),
    ).toBeNull();
  });
});

const result = (change: Partial<RunStepResult>): RunStepResult => ({
  stepIndex: 0,
  name: "Threshold",
  kind: "work",
  startedAtSec: 0,
  endedAtSec: 240,
  actualDurationSec: 240,
  actualDistanceM: 1000,
  averagePowerW: 290,
  averageHeartRateBpm: null,
  averageSpeedMps: null,
  plannedDurationSec: 240,
  plannedDistanceM: null,
  plannedMinPowerW: 282,
  plannedMaxPowerW: 296,
  inTargetPct: 80,
  ...change,
});

describe("workResultOf", () => {
  it("weighs the work steps by their time and leaves out the other steps", () => {
    expect(
      workResultOf([
        result({ kind: "warmUp", averagePowerW: 200 }),
        result({}),
        result({ averagePowerW: 300, actualDurationSec: 120, inTargetPct: 50 }),
      ]),
    ).toStrictEqual({
      lowWatts: 282,
      highWatts: 296,
      doneWatts: (290 * 240 + 300 * 120) / 360,
      inTargetPct: 70,
    });
  });

  it("is absent for a run without a work step and for laps", () => {
    expect(workResultOf(undefined)).toBeNull();
    expect(workResultOf([result({ isLap: true })])).toBeNull();
  });
});

describe("stepRows", () => {
  const workout = workoutOf(reps);
  const watts = (minWatts: number, maxWatts: number): PreparedStep => ({
    name: "Step",
    kind: "work",
    end: { type: "time", seconds: 240 },
    target: { type: "power", minWatts, maxWatts },
  });
  const inWatts = { display: { unit: "W", cpWatts: 288 }, unit: "km" } as const;

  it("has one row per step of a repeat with the target of the server", () => {
    // The warm-up, five rounds of two steps, and the cool-down.
    const steps = [
      watts(200, 230),
      ...Arr.flatten(Arr.replicate([watts(282, 294), watts(187, 216)], 5)),
      watts(188, 217),
    ];
    const rows = stepRows(workout, steps, inWatts);
    expect(Arr.map(rows, ({ count, target }) => [count, target?.from, target?.to])).toStrictEqual([
      [1, "200", "230"],
      [5, "282", "294"],
      [5, "187", "216"],
      [1, "188", "217"],
    ]);
    expect(stepsLine(rows)).toBe(
      "10 min warm-up, 5 x 4 min 282-294 W, 2 min recovery, 10 min cool-down",
    );
  });

  it("reads in percent of CP", () => {
    const rows = stepRows(
      { ...workout, elements: Arr.take(workout.elements, 1) },
      [watts(144, 288)],
      { display: { unit: "% CP", cpWatts: 288 }, unit: "km" },
    );
    expect(rows[0]?.target).toStrictEqual({ unit: "% CP", from: "50", to: "100" });
  });

  it("has the percent of CP of the workout when the server has no steps", () => {
    const work = workRow(stepRows(workout, [], inWatts));
    expect(work?.target).toMatchObject({ unit: "% CP" });
    expect(work?.target == null ? "" : rangeWithUnit(work.target)).toMatch(/^\d+-\d+% CP$/u);
  });
});

describe("the length of a distance step", () => {
  const rowsIn = (unit: "km" | "mi") => {
    const base = workoutOf("easy");
    const run = (name: string, meters: number) =>
      ({
        type: "step",
        name,
        kind: "work",
        end: { type: "meters", meters },
        target: { type: "none" },
      }) as const;
    const workout = {
      ...base,
      elements: [run("Short", 400), run("Half", 800), run("Long", 5000)],
    };
    return Arr.map(
      stepRows(workout, [], { display: { unit: "W", cpWatts: null }, unit }),
      ({ end }) => end,
    );
  };

  it("is in the unit of the runner", () => {
    expect(rowsIn("km")).toStrictEqual(["400 m", "800 m", "5 km"]);
    expect(rowsIn("mi")).toStrictEqual(["0.25 mi", "0.5 mi", "3.11 mi"]);
  });
});
