import { describe, expect, it } from "@effect/vitest";
import type { Workout, WorkoutElement, WorkoutStep } from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { instantiate } from "../src/catalogue/index.ts";
import { shownName, structureName } from "../src/Name.ts";
import { countSteps, flattenSteps, plannedWork } from "../src/Steps.ts";
import { plannedTotals } from "../src/Totals.ts";

const step = (
  kind: WorkoutStep["kind"],
  name: string,
  end: WorkoutStep["end"],
  target: WorkoutStep["target"] = { type: "none" },
): WorkoutStep => ({ type: "step", kind, name, end, target });

const seconds = (value: number): WorkoutStep["end"] => ({ type: "seconds", seconds: value });
const meters = (value: number): WorkoutStep["end"] => ({ type: "meters", meters: value });
const button: WorkoutStep["end"] = { type: "button" };

const repeat = (count: number, ...steps: ReadonlyArray<WorkoutStep>): WorkoutElement => ({
  type: "repeat",
  count,
  steps,
});

const workout = (
  family: Workout["family"],
  ...elements: ReadonlyArray<WorkoutElement>
): Workout => ({ version: 1, id: "w", name: "Typed name", family, elements });

const warmUp = step("warm-up", "Warm-up", seconds(600));
const rest = step("recovery", "Rest", seconds(60));

describe("the automatic name", () => {
  it("names one repeat with one work step", () => {
    const reps = repeat(7, step("work", "Threshold", seconds(240)), rest);
    expect(structureName(workout("reps", warmUp, reps))).toBe("7 x 4 min threshold");
    const track = repeat(6, step("work", "Rep", meters(800)), rest);
    expect(structureName(workout("reps", warmUp, track))).toBe("6 x 800 m rep");
    const odd = repeat(4, step("work", "Rep", seconds(90)), rest);
    expect(structureName(workout("reps", odd))).toBe("4 x 1:30 rep");
  });

  it("joins the names of two repeats", () => {
    const steady = repeat(3, step("work", "Steady", seconds(600)), rest);
    const fast = repeat(4, step("work", "Fast", seconds(60)), rest);
    expect(structureName(workout("steady_hard", warmUp, steady, fast))).toBe(
      "3 x 10 min steady and 4 x 1 min fast",
    );
  });

  it("names one timed work step without a repeat", () => {
    expect(
      structureName(workout("steady_hard", warmUp, step("work", "Tempo", seconds(1200)))),
    ).toBe("20 min tempo");
    expect(structureName(workout("easy", step("work", "Easy", seconds(2700))))).toBe("45 min easy");
  });

  it("names a run on distance by its whole length", () => {
    const parts = [
      step("warm-up", "Warm-up", meters(2000)),
      step("work", "Long", meters(14_000)),
      step("cool-down", "Cool-down", meters(2000)),
    ];
    expect(structureName(workout("long", ...parts))).toBe("18 km long");
    expect(structureName(workout("easy", step("work", "Easy", meters(7500))))).toBe("7.5 km easy");
  });

  it("shows an automatic name in the unit of the runner, and a typed name as it is", () => {
    const named = (base: Workout) => ({ ...base, name: structureName(base) });
    const long = named(workout("long", step("work", "Long", meters(18_000))));
    expect(shownName(long, "km")).toBe("18 km long");
    expect(shownName(long, "mi")).toBe("11.2 mi long");
    expect(shownName({ ...long, name: "18 km with Sam" }, "mi")).toBe("18 km with Sam");
    // The runner typed the text that the structure gives too.
    expect(shownName(long, "mi", false)).toBe("18 km long");
    const reps = (length: number) =>
      named(workout("reps", repeat(5, step("work", "Rep", meters(length)), rest)));
    expect(shownName(reps(2000), "mi")).toBe("5 x 1.2 mi rep");
    expect(shownName(reps(800), "mi")).toBe("5 x 800 m rep");
    const timed = named(workout("easy", step("work", "Easy", seconds(2700))));
    expect(shownName(timed, "mi")).toBe("45 min easy");
  });

  it("names another structure by its family and minutes", () => {
    const two = [step("work", "3 min", seconds(180)), step("work", "12 min", seconds(720))];
    expect(structureName(workout("test", warmUp, ...two))).toBe("Test 25 min");
    const outside = step("work", "Tempo", seconds(1200));
    const reps = repeat(4, step("work", "Fast", seconds(60)), rest);
    expect(structureName(workout("steady_hard", outside, reps))).toBe("Steady hard 28 min");
    expect(structureName(workout("easy", step("work", "Easy", button)))).toBe("Easy");
  });

  it("stays inside the length limit", () => {
    const long = step("work", Str.repeat(200)("x"), seconds(600));
    expect(structureName(workout("easy", long))).toBe("Easy 10 min");
  });
});

describe("the planned totals", () => {
  it("counts one hour at critical power as a load of 100", () => {
    const hour = step("work", "Hard", seconds(3600), {
      type: "percentCp",
      lowPct: 98,
      highPct: 102,
    });
    expect(plannedTotals(workout("test", hour), 250, 3)).toEqual({
      seconds: 3600,
      distanceM: 10_800,
      load: 100,
    });
    const watts = step("work", "Hard", seconds(3600), {
      type: "watts",
      minWatts: 120,
      maxWatts: 130,
    });
    expect(plannedTotals(workout("test", watts), 250, 3).load).toBe(25);
  });

  it("counts a power target with the limits that the watch gets", () => {
    const easiest = step("work", "Walk", seconds(3600), {
      type: "percentCp",
      lowPct: 10,
      highPct: 15,
    });
    // The watch gets 10 W to 10 W at a critical power of 50 W: 20 percent.
    expect(plannedTotals(workout("easy", easiest), 50, null).load).toBe(4);
    const hardest = step("work", "Sprint", seconds(3600), {
      type: "watts",
      minWatts: 3000,
      maxWatts: 5000,
    });
    expect(plannedTotals(workout("reps", hardest), 1000, null).load).toBe(900);
  });

  it("counts a step without a power target at 70 percent", () => {
    expect(plannedTotals(workout("easy", step("work", "Easy", seconds(3600))), 250, null)).toEqual({
      seconds: 3600,
      load: 49,
    });
  });

  it.effect("takes the seconds of a distance step from the speed", () =>
    Effect.gen(function* () {
      const long = yield* instantiate("long", {});
      expect(plannedTotals(long, 250, 3)).toMatchObject({ seconds: 6000, distanceM: 18_000 });
      expect(plannedTotals(long, 250, null)).toEqual({
        distanceM: 18_000,
      });
      expect(plannedTotals(long, null, 3)).toEqual({
        seconds: 6000,
        distanceM: 18_000,
      });
    }),
  );

  it("has no total with a step until the button", () => {
    expect(plannedTotals(workout("easy", warmUp, step("work", "Easy", button)), 250, 3)).toEqual(
      {},
    );
  });

  it("counts the steps after the repeats", () => {
    const { elements } = workout("reps", warmUp, repeat(3, rest, rest));
    expect(countSteps(elements)).toBe(7);
    expect(flattenSteps(elements)).toHaveLength(7);
  });
});

describe("the planned work", () => {
  it("gives each work step its place, its time or its distance", () => {
    const reps = repeat(2, step("work", "Rep", meters(400)), rest);
    const last = [step("work", "Fast", seconds(60)), step("work", "Open", button)];
    expect(plannedWork(workout("reps", warmUp, reps, ...last))).toStrictEqual([
      { stepIndex: 1, durationSec: null, distanceM: 400 },
      { stepIndex: 3, durationSec: null, distanceM: 400 },
      { stepIndex: 5, durationSec: 60, distanceM: null },
      { stepIndex: 6, durationSec: null, distanceM: null },
    ]);
  });
});
