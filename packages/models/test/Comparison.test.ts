import { describe, expect, it } from "@effect/vitest";
import {
  type ComparedRun,
  isComparableRun,
  isEqualWork,
  isStartOfWork,
  type PlannedExtent,
  repState,
  usualValue,
} from "../src/Comparison.ts";

const time = (durationSec: number): PlannedExtent => ({ durationSec, distanceM: null });
const distance = (distanceM: number): PlannedExtent => ({ durationSec: null, distanceM });
const open: PlannedExtent = { durationSec: null, distanceM: null };

describe("isEqualWork", () => {
  it("is true for the same times and distances in the same order", () => {
    expect(isEqualWork([time(240), distance(400)], [time(240), distance(400)])).toBe(true);
  });

  it("is false for another number of steps, another extent and another order", () => {
    expect(isEqualWork([time(240)], [time(240), time(240)])).toBe(false);
    expect(isEqualWork([time(240), time(240)], [time(240)])).toBe(false);
    expect(isEqualWork([time(240)], [time(241)])).toBe(false);
    expect(isEqualWork([time(400)], [distance(400)])).toBe(false);
    expect(isEqualWork([time(240), time(60)], [time(60), time(240)])).toBe(false);
  });

  it("is false without work and with a step that has no planned end", () => {
    expect(isEqualWork([], [])).toBe(false);
    expect(isEqualWork([open], [open])).toBe(false);
  });
});

describe("isStartOfWork", () => {
  it("is true for the first steps of the work and for all of it", () => {
    expect(isStartOfWork([], [time(240)])).toBe(true);
    expect(isStartOfWork([time(240)], [time(240), time(60)])).toBe(true);
    expect(isStartOfWork([time(240)], [time(240)])).toBe(true);
  });

  it("is false for more steps or another step", () => {
    expect(isStartOfWork([time(240), time(240)], [time(240)])).toBe(false);
    expect(isStartOfWork([time(60)], [time(240), time(60)])).toBe(false);
  });
});

const DAY_MS = 86_400_000;
const NOW = 1_000 * DAY_MS;

const run = (overrides: Partial<ComparedRun> = {}): ComparedRun => ({
  startedAt: NOW,
  family: "easy",
  isRace: false,
  powerSource: "pod",
  distanceM: 10_000,
  ...overrides,
});

const earlier = (overrides: Partial<ComparedRun> = {}): ComparedRun =>
  run({ startedAt: NOW - DAY_MS, ...overrides });

describe("isComparableRun", () => {
  it("takes an earlier run of the same family", () => {
    expect(isComparableRun(run(), earlier())).toBe(true);
    expect(isComparableRun(run(), earlier({ family: "long" }))).toBe(false);
    expect(isComparableRun(run(), run())).toBe(false);
    expect(isComparableRun(run(), run({ startedAt: NOW + 1 }))).toBe(false);
  });

  it("takes no run without a family", () => {
    expect(isComparableRun(run({ family: null }), earlier({ family: null }))).toBe(false);
  });

  it("takes only a run with power on the same scale", () => {
    expect(isComparableRun(run(), earlier({ powerSource: "watch" }))).toBe(false);
    expect(isComparableRun(run(), earlier({ powerSource: "unknown" }))).toBe(true);
    expect(isComparableRun(run({ powerSource: "unknown" }), earlier())).toBe(true);
  });

  it("compares a race with a race of the same distance, in each family", () => {
    const race = run({ isRace: true, family: null });
    expect(isComparableRun(race, earlier({ isRace: true, family: "test" }))).toBe(true);
    expect(isComparableRun(race, earlier({ isRace: true, distanceM: 10_300 }))).toBe(true);
    expect(isComparableRun(race, earlier({ isRace: true, distanceM: 10_301 }))).toBe(false);
    expect(isComparableRun(race, earlier({ isRace: true, distanceM: 9_699 }))).toBe(false);
    expect(isComparableRun(race, earlier())).toBe(false);
    expect(isComparableRun(run(), earlier({ isRace: true }))).toBe(false);
  });
});

describe("usualValue", () => {
  it("is the median, with the number of values", () => {
    expect(usualValue([1, 9, 2])).toStrictEqual({ value: 2, count: 3 });
    expect(usualValue([1, 9, 2, 4])).toStrictEqual({ value: 3, count: 4 });
  });

  it("has no value below 3 values, and still gives the number", () => {
    expect(usualValue([1, null, 2])).toStrictEqual({ value: null, count: 2 });
    expect(usualValue([])).toStrictEqual({ value: null, count: 0 });
  });

  it("does not count a value that is not finite", () => {
    expect(usualValue([1, 2, Number.NaN])).toStrictEqual({ value: null, count: 2 });
    expect(usualValue([1, 2, 3, Number.POSITIVE_INFINITY])).toStrictEqual({ value: 2, count: 3 });
  });
});

describe("repState", () => {
  it("is not done without a step", () => {
    expect(repState(time(240), null)).toBe("not-done");
  });

  it("is done from 90% of the planned time or distance", () => {
    expect(repState(time(240), { durationSec: 216, distanceM: 0 })).toBe("done");
    expect(repState(time(240), { durationSec: 215, distanceM: 9_999 })).toBe("cut-short");
    expect(repState(distance(400), { durationSec: 1, distanceM: 360 })).toBe("done");
    expect(repState(distance(400), { durationSec: 999, distanceM: 359 })).toBe("cut-short");
  });

  it("is done for a step that the runner ends with the button", () => {
    expect(repState(open, { durationSec: 5, distanceM: 10 })).toBe("done");
  });
});
