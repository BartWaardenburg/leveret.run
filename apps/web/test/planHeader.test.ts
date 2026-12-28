import { describe, expect, it } from "@effect/vitest";
import type { GoalRace } from "@leveret/contract/Plan";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import { planReadouts } from "../src/app/PlanHeader.ts";
import { daysBetween } from "../src/app/plan.ts";
import { samplePrediction } from "./apiFake.ts";

/** Noon UTC on Thursday 17 December 2026. */
const NOW = Date.UTC(2026, 11, 17, 12);

/** A half marathon with a goal of 1:25:00 on 14 February 2027. */
const race: GoalRace = {
  name: "Amsterdam Half Marathon",
  date: "2027-02-14",
  distanceKm: 21.1,
  targetMinSec: 5100,
  targetMaxSec: 5100,
};

const fitness: FitnessReportDocument = {
  version: 1,
  latestCpWatts: 305,
  series: [],
  cpHistory: [],
};

describe("the plan header", () => {
  it("shows the goal race, the weeks to the race, the target, the range and the CP", () => {
    const values = planReadouts(race, samplePrediction, fitness, null, NOW);
    expect(values.goal).toBe("Amsterdam Half Marathon");
    expect(values.raceIn).toBe("in 8 weeks");
    expect(values.target).toBe("1:25:00");
    expect(values.predicted).toBe("1:38:37 to 1:44:43");
    expect(values.cp).toBe("305 W");
  });

  it("counts days in the last week and hides the time before the clock and after the race", () => {
    const sixDaysBefore = Date.UTC(2027, 1, 8, 12);
    expect(planReadouts(race, null, null, null, sixDaysBefore).raceIn).toBe("in 6 days");
    expect(planReadouts(race, null, null, null, Date.UTC(2027, 1, 14, 12)).raceIn).toBe("today");
    expect(planReadouts(race, null, null, null, null).raceIn).toBeNull();
    expect(planReadouts(race, null, null, null, Date.UTC(2027, 1, 15)).raceIn).toBeNull();
  });

  it("has no values without a plan and without data", () => {
    expect(planReadouts(null, null, null, null, NOW)).toStrictEqual({
      goal: null,
      raceIn: null,
      target: "-",
      predicted: "-",
      cp: "-",
    });
  });
});

describe("the days to a race", () => {
  it("counts the days between two dates", () => {
    expect(daysBetween("2026-12-17", "2027-02-14")).toBe(59);
    expect(daysBetween("2026-12-17", "2026-12-17")).toBe(0);
    expect(daysBetween("2026-12-17", "not a date")).toBeNull();
  });
});
