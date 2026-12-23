import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "../src/IsoDate.ts";
import {
  computeFitnessSeries,
  decayFactor,
  FATIGUE_DAYS,
  FITNESS_DAYS,
  FITNESS_MODEL_VERSION,
  nextAverage,
  restFitness,
  seriesThrough,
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
      date: formatEpochDayToIsoDate(20454 + index),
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

  it("fills missing rest days, sums duplicate dates, and sorts unsorted inputs", () => {
    const withGap = computeFitnessSeries([
      { date: "2026-05-30", load: 100 },
      { date: "2026-05-01", load: 60 },
      { date: "2026-05-01", load: 40 },
    ]);
    expect(withGap.length).toBe(30);
    expect(withGap[0]?.date).toBe("2026-05-01");
    expect(withGap[0]?.load).toBe(100);
    expect(withGap[1]?.date).toBe("2026-05-02");
    expect(withGap[1]?.load).toBe(0);
    expect(withGap[29]?.date).toBe("2026-05-30");
    expect(withGap[29]?.fatigue).toBeCloseTo(13.5, 1);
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

describe("the fitness after rest days", () => {
  it("decays fitness and fatigue with no load", () => {
    const rested = restFitness({ fitness: 40, fatigue: 50 }, 7);
    expect(rested.fitness).toBeCloseTo(40 * decayFactor(FITNESS_DAYS) ** 7, 10);
    expect(rested.fatigue).toBeCloseTo(50 * decayFactor(FATIGUE_DAYS) ** 7, 10);
    expect(rested.form).toBeCloseTo(rested.fitness - rested.fatigue, 10);
  });

  it("keeps the point for zero or invalid rest days", () => {
    expect(restFitness({ fitness: 40, fatigue: 50 }, 0)).toStrictEqual({
      fitness: 40,
      fatigue: 50,
      form: -10,
    });
    expect(restFitness({ fitness: 40, fatigue: 50 }, Number.NaN).form).toBe(-10);
  });
});

describe("the series up to today", () => {
  const series = computeFitnessSeries([
    { date: "2026-12-18", load: 90 },
    { date: "2026-12-20", load: 60 },
  ]);

  it("adds a day with no load for each day after the newest run", () => {
    const longer = seriesThrough(series, "2026-12-23");
    // The model itself gives the same days when it reads loads of 0.
    const expected = computeFitnessSeries([
      { date: "2026-12-18", load: 90 },
      { date: "2026-12-20", load: 60 },
      { date: "2026-12-23", load: 0 },
    ]);
    expect(longer).toHaveLength(expected.length);
    for (const [index, day] of longer.entries()) {
      expect(day.date).toBe(expected[index]?.date);
      expect(day.load).toBe(expected[index]?.load);
      expect(day.fitness).toBeCloseTo(expected[index]?.fitness ?? Number.NaN, 10);
      expect(day.form).toBeCloseTo(expected[index]?.form ?? Number.NaN, 10);
    }
  });

  it("keeps a series that already has today, and an empty one", () => {
    expect(seriesThrough(series, "2026-12-20")).toBe(series);
    expect(seriesThrough(series, "2026-12-01")).toBe(series);
    expect(seriesThrough(series, "today")).toBe(series);
    expect(seriesThrough([], "2026-12-23")).toStrictEqual([]);
  });
});
