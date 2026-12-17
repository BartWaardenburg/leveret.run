import { describe, expect, it } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import { planReadouts } from "../src/app/PlanRibbon.ts";
import { daysBetween, goalCpWatts, predictRace, starterWeeks } from "../src/app/plan.ts";
import { seasonRuns } from "./seasonFake.ts";

/** Noon UTC on Thursday 17 December 2026. */
const NOW = Date.UTC(2026, 11, 17, 12);

/** A half marathon plan with a goal of 1:25:00 on 14 February 2027. */
const plan: TrainingPlan = {
  goalRace: {
    name: "Amsterdam Half Marathon",
    date: "2027-02-14",
    distanceKm: 21.1,
    targetMinSec: 5100,
    targetMaxSec: 5100,
  },
  blockWeeks: starterWeeks(45, "2026-12-14"),
  adaptations: [],
  updatedAt: NOW,
  changeSeq: 1,
};

const fitness: FitnessReportDocument = {
  version: 1,
  latestCpWatts: 305,
  series: [],
  cpHistory: [],
};

describe("the plan ribbon", () => {
  it("shows the goal race, the weeks to the race, the target, the range and the CP", () => {
    const values = planReadouts(plan, seasonRuns, fitness, null, NOW);
    const prediction = predictRace("half", 305, seasonRuns);
    expect(prediction).not.toBeNull();
    expect(values.goal).toBe("Half marathon");
    expect(values.raceIn).toBe("8 weeks");
    expect(values.target).toBe("1:25:00");
    expect(values.predicted).toMatch(/^\d:\d{2}:\d{2} to \d:\d{2}:\d{2}$/u);
    expect(values.cp).toBe("305 W");
  });

  it("counts days in the last week and hides the time before the clock and after the race", () => {
    const sixDaysBefore = Date.UTC(2027, 1, 8, 12);
    expect(planReadouts(plan, null, null, null, sixDaysBefore).raceIn).toBe("6 days");
    expect(planReadouts(plan, null, null, null, null).raceIn).toBe("-");
    expect(planReadouts(plan, null, null, null, Date.UTC(2027, 1, 15)).raceIn).toBe("-");
  });

  it("shows dashes without a plan and without data", () => {
    expect(planReadouts(null, null, null, null, NOW)).toStrictEqual({
      goal: "-",
      raceIn: "-",
      target: "-",
      predicted: "-",
      cp: "-",
    });
  });
});

describe("the goal CP", () => {
  it("is the CP whose predicted race time is the goal", () => {
    const prediction = predictRace("half", 305, seasonRuns);
    if (prediction === null) {
      return expect.unreachable("the season gives a prediction");
    }
    const cp = goalCpWatts("half", prediction.seconds, prediction.economy);
    expect(cp).toBeCloseTo(305, 2);
    const faster = goalCpWatts("half", prediction.seconds - 60, prediction.economy) ?? 0;
    expect(faster).toBeGreaterThan(305);
    expect(goalCpWatts("half", 0, prediction.economy)).toBeNull();
    expect(goalCpWatts("half", 5100, 0)).toBeNull();
  });

  it("counts the days between two dates", () => {
    expect(daysBetween("2026-12-17", "2027-02-14")).toBe(59);
    expect(daysBetween("2026-12-17", "2026-12-17")).toBe(0);
    expect(daysBetween("2026-12-17", "not a date")).toBeNull();
  });
});
