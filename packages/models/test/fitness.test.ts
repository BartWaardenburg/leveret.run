import { describe, expect, it } from "@effect/vitest";
import {
  computeFitnessSeries,
  decayFactor,
  FATIGUE_DAYS,
  FITNESS_DAYS,
  FITNESS_MODEL_VERSION,
  nextAverage,
} from "../src/Fitness.ts";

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

  it("converges fitness and fatigue to steady-state daily load with form near zero", () => {
    const dailyLoad = 60;
    const days = Array.from({ length: 365 }, (_, index) => ({
      date: `day-${String(index + 1)}`,
      load: dailyLoad,
    }));

    const series = computeFitnessSeries(days);
    expect(FITNESS_MODEL_VERSION).toBe("fitness-v1");
    expect(series.length).toBe(365);

    const last = series[series.length - 1];
    expect(last).toBeDefined();
    if (last === undefined) {
      return;
    }
    expect(last.fitness).toBeCloseTo(dailyLoad, 1);
    expect(last.fatigue).toBeCloseTo(dailyLoad, 6);
    expect(last.form).toBeCloseTo(0, 1);
  });

  it("produces positive form during rest after sustained load", () => {
    const series = computeFitnessSeries(
      [
        { date: "2026-05-01", load: 0 },
        { date: "2026-05-02", load: 0 },
        { date: "2026-05-03", load: 0 },
      ],
      { fitness: 60, fatigue: 60 },
    );
    const last = series[series.length - 1];
    expect(last).toBeDefined();
    if (last === undefined) {
      return;
    }
    expect(last.fitness).toBeGreaterThan(last.fatigue);
    expect(last.form).toBeGreaterThan(0);
    expect(last.form).toBeCloseTo(last.fitness - last.fatigue, 12);
  });

  it("handles empty input and non-finite or non-positive parameters safely", () => {
    expect(computeFitnessSeries([])).toEqual([]);
    expect(decayFactor(0)).toBe(0);
    expect(decayFactor(-7)).toBe(0);
    const sanitized = computeFitnessSeries([
      { date: "2026-05-01", load: Number.NaN },
      { date: "2026-05-02", load: -20 },
    ]);
    expect(sanitized[0]?.load).toBe(0);
    expect(sanitized[1]?.load).toBe(0);
    expect(Number.isFinite(sanitized[1]?.fitness)).toBe(true);
  });
});
