import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { elevationGainM } from "../src/Route.ts";
import { climbPerPart } from "../src/RouteClimb.ts";

const profile = (elevationM: ReadonlyArray<number>, stepM = 1000) => ({
  distanceM: Arr.map(elevationM, (_, index) => index * stepM),
  elevationM,
});
const sum = (values: ReadonlyArray<number>): number =>
  Arr.reduce(values, 0, (total, value) => total + value);

describe("climbPerPart", () => {
  it("gives each part the climb between its ends", () => {
    expect(climbPerPart(profile([0, 10, 0, 20, 20]), [2000, 4000])).toStrictEqual([10, 20]);
  });

  it("splits a climb over the end of a part by distance", () => {
    expect(climbPerPart(profile([0, 0, 30, 30], 1000), [1500, 3000])).toStrictEqual([15, 15]);
  });

  it("drops a rise below the threshold", () => {
    expect(climbPerPart(profile([0, 2, 0, 2, 0]), [2000, 4000])).toStrictEqual([0, 0]);
  });

  it("adds up to the climb of the whole line", () => {
    const line = profile([5, 9, 7, 14, 13, 30, 12, 13, 14, 15, 11], 500);
    expect(sum(climbPerPart(line, [700, 1900, 3300, 5000]))).toBeCloseTo(
      elevationGainM(line.elevationM),
      9,
    );
  });

  it("stretches the profile over a race with another length", () => {
    // The measured line is 4 km and the race is 4.1 km, so the ends of the parts move with it.
    const parts = climbPerPart(profile([0, 10, 0, 20, 20]), [2050, 4100]);
    expect(parts[0]).toBeCloseTo(10, 9);
    expect(parts[1]).toBeCloseTo(20, 9);
  });

  it("has no climb without a profile or without parts", () => {
    expect(climbPerPart({ distanceM: [], elevationM: [] }, [1000, 2000])).toStrictEqual([0, 0]);
    expect(climbPerPart(profile([0, 10]), [])).toStrictEqual([]);
  });
});
