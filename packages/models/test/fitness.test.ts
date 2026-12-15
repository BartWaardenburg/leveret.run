import { describe, expect, it } from "@effect/vitest";
import { decayFactor, FATIGUE_DAYS, FITNESS_DAYS, nextAverage } from "../src/Fitness.ts";

describe("the fitness update", () => {
  it("uses the update factors of 0010 for 42 and 7 days", () => {
    expect(decayFactor(FITNESS_DAYS)).toBeCloseTo(0.976472, 6);
    expect(decayFactor(FATIGUE_DAYS)).toBeCloseTo(0.866878, 6);
  });

  it("keeps the average when the load equals the average", () => {
    expect(nextAverage(50, 50, FITNESS_DAYS)).toBeCloseTo(50, 10);
  });

  it("moves the average towards the load by one minus the factor", () => {
    expect(nextAverage(0, 100, FITNESS_DAYS)).toBeCloseTo(100 * (1 - 0.976472), 4);
  });
});
