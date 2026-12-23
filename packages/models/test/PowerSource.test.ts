import { describe, expect, it } from "@effect/vitest";
import {
  chooseLoadBasis,
  isFromEasyRuns,
  isOnActiveScale,
  type LoadBasis,
  type LoadCandidates,
  type MeasuredPowerSource,
  type RunPowerSource,
} from "../src/PowerSource.ts";

describe("isOnActiveScale", () => {
  const cases: ReadonlyArray<readonly [RunPowerSource, MeasuredPowerSource | null, boolean]> = [
    ["pod", "pod", true],
    ["watch", "pod", false],
    ["pod", "watch", false],
    ["unknown", "pod", true],
    ["unknown", "watch", true],
    ["watch", null, true],
  ];
  for (const [source, active, expected] of cases) {
    it(`is ${expected} for ${source} with ${active ?? "no"} active source`, () => {
      expect(isOnActiveScale(source, active)).toBe(expected);
    });
  }
});

describe("chooseLoadBasis", () => {
  const all: LoadCandidates = {
    ownCpWatts: 270,
    strydCpWatts: 268,
    otherCpWatts: 310,
    averagePowerW: 220,
  };
  const cases: ReadonlyArray<readonly [Partial<LoadCandidates>, LoadBasis, number]> = [
    [{}, "critical-power", 270],
    [{ ownCpWatts: null }, "stryd", 268],
    [{ ownCpWatts: null, strydCpWatts: 0 }, "other-source", 310],
    [{ ownCpWatts: null, strydCpWatts: null, otherCpWatts: null }, "average-power", 220],
  ];
  for (const [change, basis, watts] of cases) {
    it(`takes ${basis}`, () => {
      expect(chooseLoadBasis({ ...all, ...change })).toEqual({ basis, watts });
    });
  }

  it("is null without a value above zero", () => {
    const none = { ownCpWatts: null, strydCpWatts: null, otherCpWatts: null, averagePowerW: 0 };
    expect(chooseLoadBasis(none)).toBeNull();
  });
});

describe("isFromEasyRuns", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<number>, number, boolean]> = [
    ["easy runs at almost its value", [200, 198, 202, 199, 201], 201.6, true],
    ["half of the runs at the share of a race", [180, 180, 140, 140], 200, true],
    ["one hard run between easy runs", [250, 195, 190, 200, 195], 270, false],
    ["a race and normal training", [252, 200, 230, 190, 195], 270, false],
    ["no run with an average", [], 270, false],
  ];
  for (const [name, averages, cpWatts, expected] of cases) {
    it(`is ${expected} for ${name}`, () => {
      expect(isFromEasyRuns(averages, cpWatts)).toBe(expected);
    });
  }
});
