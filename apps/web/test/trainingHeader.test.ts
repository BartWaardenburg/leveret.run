import { describe, expect, it } from "@effect/vitest";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { restFitness } from "@leveret/models/Fitness";
import { trainingReadouts } from "../src/app/TrainingHeader.ts";
import { relativeWeekName } from "../src/app/runStats.ts";
import { seasonRuns } from "./seasonFake.ts";

const DAY_MS = 86_400_000;

/** Noon UTC on Thursday 17 December 2026. */
const NOW = Date.UTC(2026, 11, 17, 12);

/** A run of the season moved to `daysAgo` days before `NOW`, with a distance and a duration. */
const runAt = (
  index: number,
  daysAgo: number,
  distanceM: number,
  durationSec: number,
  load?: number,
): RunSummary => {
  const base = seasonRuns[index];
  if (base === undefined) {
    return expect.unreachable("the season has this run");
  }
  return {
    ...base,
    startedAt: NOW - daysAgo * DAY_MS,
    distanceM,
    durationSec,
    ...(load === undefined ? {} : { load }),
  };
};

const point = (date: string, load: number): FitnessReportDocument["series"][number] => ({
  date,
  load,
  fitness: 40,
  fatigue: 50,
  form: -7.4,
});

const fitness: FitnessReportDocument = {
  version: 1,
  latestCpWatts: 305,
  series: [
    point("2026-12-10", 90),
    point("2026-12-11", 20),
    point("2026-12-16", 30),
    point("2026-12-17", 12),
  ],
  cpHistory: [],
};

describe("the training header", () => {
  it("sums the runs and the load of the seven days up to now", () => {
    const runs = [
      runAt(0, 1, 10_000, 3600, 30),
      runAt(1, 6.9, 5_000, 1800, 32),
      runAt(2, 7.1, 20_000, 7200, 90),
    ];
    expect(trainingReadouts(runs, fitness, null, NOW)).toStrictEqual({
      weekDistance: "15.0 km",
      cp: "305 W",
      weekLoad: { text: "62", estimated: false },
      form: "\u22127",
    });
  });

  it("counts the load of a run in the same window as its distance", () => {
    const readouts = trainingReadouts([runAt(0, 6.75, 10_000, 3600, 90)], fitness, null, NOW);
    expect([readouts.weekDistance, readouts.weekLoad]).toStrictEqual([
      "10.0 km",
      { text: "90", estimated: false },
    ]);
  });

  it("marks the sum of the loads when one of them is an estimate", () => {
    const runs = [
      runAt(0, 1, 10_000, 3600, 30),
      { ...runAt(1, 2, 5_000, 1800, 32), loadBasis: "other-source" as const },
    ];
    expect(trainingReadouts(runs, fitness, null, NOW).weekLoad).toStrictEqual({
      text: "62",
      estimated: true,
    });
  });

  it("takes the load of the day for a run without a stored load", () => {
    const { load: _load, ...run } = runAt(0, 1, 10_000, 3600);
    const legacy = { ...run, localDate: "2026-12-16" };
    const day = { ...fitness, series: [point("2026-12-16", 61)] };
    expect(trainingReadouts([legacy], day, null, NOW).weekLoad).toStrictEqual({
      text: "61",
      estimated: false,
    });
    expect(trainingReadouts([legacy], { ...day, series: [] }, null, NOW).weekLoad.text).toBe("-");
    expect(trainingReadouts([], day, null, NOW).weekLoad.text).toBe("0");
  });

  it("has no CP value without a manual or a fitted CP", () => {
    expect(trainingReadouts([], { ...fitness, latestCpWatts: null }, null, NOW).cp).toBe("-");
  });

  it("decays the form of the newest day to today after rest days", () => {
    const rested: FitnessReportDocument = {
      ...fitness,
      series: [{ date: "2026-12-10", load: 0, fitness: 40, fatigue: 50, form: -10 }],
    };
    const expected = restFitness({ fitness: 40, fatigue: 50 }, 7).form;
    expect(Math.round(expected)).toBe(15);
    expect(trainingReadouts([], rested, null, NOW).form).toBe("15");
  });

  it("shows no week readouts before the clock is read", () => {
    const readouts = trainingReadouts([runAt(0, 1, 10_000, 3600)], null, null, null);
    expect([readouts.weekDistance, readouts.weekLoad.text, readouts.cp]).toStrictEqual([
      "-",
      "-",
      "-",
    ]);
  });
});

describe("the name of a week of the runs list", () => {
  const week = (monday: string) => ({
    key: String(Date.parse(`${monday}T00:00:00Z`) / DAY_MS),
    name: "Week 50",
    range: "",
    runs: [],
  });

  it("names this week and last week from the clock, and older weeks by number", () => {
    expect(relativeWeekName(week("2026-12-14"), NOW, "UTC")).toBe("This week");
    expect(relativeWeekName(week("2026-12-07"), NOW, "UTC")).toBe("Last week");
    expect(relativeWeekName(week("2026-11-30"), NOW, "UTC")).toBe("Week 50");
    expect(relativeWeekName(week("2026-12-14"), null, "UTC")).toBe("Week 50");
  });
});
