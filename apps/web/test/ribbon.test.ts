import { describe, expect, it } from "@effect/vitest";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { ribbonReadouts } from "../src/app/TelemetryRibbon.ts";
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
): RunSummary => {
  const base = seasonRuns[index];
  if (base === undefined) {
    return expect.unreachable("the season has this run");
  }
  return { ...base, startedAt: NOW - daysAgo * DAY_MS, distanceM, durationSec };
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

describe("the telemetry ribbon", () => {
  it("sums the runs and the load of the seven days up to now", () => {
    const runs = [
      runAt(0, 1, 10_000, 3600),
      runAt(1, 6.9, 5_000, 1800),
      runAt(2, 7.1, 20_000, 7200),
    ];
    expect(ribbonReadouts(runs, fitness, null, NOW)).toStrictEqual({
      weekKm: "15.0 km",
      weekTime: "1h 30m",
      cp: "305 W",
      weekRuns: "2",
      weekLoad: "62",
      form: "\u22127",
      lastRun: "16 Dec 2026",
    });
  });

  it("shows no week readouts before the clock is read", () => {
    const readouts = ribbonReadouts([runAt(0, 1, 10_000, 3600)], null, null, null);
    expect([readouts.weekKm, readouts.weekRuns, readouts.weekLoad, readouts.cp]).toStrictEqual([
      "-",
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
    expect(relativeWeekName(week("2026-12-14"), NOW)).toBe("This week");
    expect(relativeWeekName(week("2026-12-07"), NOW)).toBe("Last week");
    expect(relativeWeekName(week("2026-11-30"), NOW)).toBe("Week 50");
    expect(relativeWeekName(week("2026-12-14"), null)).toBe("Week 50");
  });
});
