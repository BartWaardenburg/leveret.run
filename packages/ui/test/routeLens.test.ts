import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  centredMean,
  lensBands,
  type LensColumns,
  type LensZones,
  shownLenses,
  windowGrades,
} from "../src/geometry/routeLens.ts";

const none = (length: number): ReadonlyArray<null> => Arr.makeBy(length, () => null);

/** Columns with one sample each minute, so the mean of 10 seconds is the sample itself. */
const columns = (length: number, given: Partial<LensColumns>): LensColumns => ({
  elapsedSec: Arr.makeBy(length, (index) => index * 60),
  powerW: none(length),
  heartRateBpm: none(length),
  speedMps: none(length),
  distanceM: none(length),
  altitudeM: none(length),
  ...given,
});

const zones: LensZones = { cpWatts: 200, boundariesPct: [75, 85, 93, 100] };

describe("the power lens", () => {
  const powerW = [149, 150, 170, 186, 200, null];

  it("puts a value on a boundary in the higher zone", () => {
    const bands = lensBands("power", columns(6, { powerW }), zones);
    expect(bands.steps).toStrictEqual([0, 1, 2, 3, 4, null]);
    expect(bands).toMatchObject({ breaks: [75, 85, 93, 100], unit: "percent" });
  });

  it("uses fifths without a CP and with another number of zones", () => {
    const without = lensBands("power", columns(6, { powerW }), { ...zones, cpWatts: null });
    expect(without).toStrictEqual({
      steps: [0, 1, 2, 3, 4, null],
      breaks: [149, 150, 170, 186],
      unit: "value",
    });
    const four = { ...zones, boundariesPct: [75, 90, 100] };
    expect(lensBands("power", columns(6, { powerW }), four)).toStrictEqual(without);
  });
});

describe("the pace and heart rate lenses", () => {
  it("splits the samples into fifths of equal size, from slow to fast", () => {
    const speedMps = Arr.makeBy(10, (index) => 3 + index / 10);
    expect(lensBands("pace", columns(10, { speedMps }), zones).steps).toStrictEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4,
    ]);
  });

  it("gives a standing runner no pace", () => {
    const { steps } = lensBands("pace", columns(3, { speedMps: [0.4, 3, 4] }), zones);
    expect(steps[0]).toBeNull();
  });

  it("puts equal samples in one step", () => {
    const { steps } = lensBands(
      "heartRate",
      columns(5, { heartRateBpm: [140, 140, 140, 140, 140] }),
      zones,
    );
    expect(new Set(steps).size).toBe(1);
  });
});

describe("the grade lens", () => {
  /** Two samples 100 m apart with a rise of `grade` percent. */
  const step = (grade: number): number | null | undefined =>
    lensBands("grade", columns(2, { distanceM: [0, 100], altitudeM: [50, 50 + grade] }), zones)
      .steps[0];

  it("puts a grade on a break in the step nearer to flat", () => {
    expect(Arr.map([-6, -5, -3, -2, 0, 2, 3, 5, 6], step)).toStrictEqual([
      0, 1, 1, 2, 2, 2, 3, 3, 4,
    ]);
  });

  it("has no grade for a route shorter than its window", () => {
    expect(windowGrades([0, 10, 20], [1, 2, 3])).toStrictEqual([null, null, null]);
  });

  it("measures over at least 30 m and moves the window inwards at the ends", () => {
    const distanceM = Arr.makeBy(11, (index) => index * 10);
    const altitudeM = Arr.map(distanceM, (metres) => metres * 0.04);
    for (const grade of windowGrades(distanceM, altitudeM)) {
      expect(grade).toBeCloseTo(4, 6);
    }
  });

  it("keeps a sample without an altitude without a grade", () => {
    expect(windowGrades([0, 50, 100], [0, null, 5])).toStrictEqual([5, null, 5]);
  });
});

describe("the mean of a value lens", () => {
  it("takes the 10 seconds around a sample and skips missing samples", () => {
    const seconds = Arr.makeBy(20, (index) => index);
    const values = Arr.map(seconds, (second) => (second === 8 ? null : second < 10 ? 100 : 200));
    const mean = centredMean(seconds, values);
    expect(mean[2]).toBe(100);
    expect(mean[8]).toBeNull();
    // The seconds 5 to 14 without second 8: four of 100 and five of 200.
    expect(mean[10]).toBeCloseTo((4 * 100 + 5 * 200) / 9, 5);
    expect(mean[19]).toBe(200);
  });
});

describe("the lenses of the picker", () => {
  it("shows only the lenses with a value, in one order", () => {
    const all = columns(2, {
      powerW: [200, 210],
      heartRateBpm: [140, null],
      speedMps: [3, 3],
      distanceM: [0, 100],
      altitudeM: [1, 2],
    });
    expect(shownLenses(all, true)).toStrictEqual(["target", "power", "pace", "heartRate", "grade"]);
    expect(shownLenses(columns(2, { speedMps: [3, 3] }), false)).toStrictEqual(["pace"]);
    expect(shownLenses(columns(2, { speedMps: [0, 0.2] }), false)).toStrictEqual([]);
  });

  it("hides the pace of a runner who stands but for one second", () => {
    const standing = columns(10, {
      elapsedSec: Arr.makeBy(10, (index) => index),
      speedMps: Arr.makeBy(10, (index) => (index === 4 ? 0.6 : 0)),
    });
    expect(lensBands("pace", standing, zones).breaks).toStrictEqual([]);
    expect(shownLenses(standing, false)).toStrictEqual([]);
  });
});
