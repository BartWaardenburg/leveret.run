import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import { fitnessAfter } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import { mondayOf } from "../src/generate/Calendar.ts";
import type { GeneratedWeek, PlanInput } from "../src/generate/Plan.ts";
import { isHardTemplate, MONDAY, planInput } from "./support/generation.ts";
import { type Rebuild, replay, shapeOf } from "./support/replay.ts";

const fitnessOf = (fitness: number): Partial<PlanInput> => ({
  weekEndFitness: [fitness, fitness, fitness, fitness],
  meanWeeklyLoad: fitness * 7,
});

/** A runner with 300 a week for the 3 weeks before the plan. */
const newcomer: Partial<PlanInput> = {
  firstRunDay: MONDAY - 21,
  meanWeeklyLoad: 300,
  weekEndFitness: Arr.map([0, 7, 14, 21], (days) =>
    fitnessAfter(
      0,
      Arr.makeBy(21, (day) => (day < days ? 300 / 7 : 0)),
    ),
  ),
  runDays: { weekdays: [1, 3, 5, 6], longDay: 6 },
};

const RUNNERS: ReadonlyArray<readonly [string, PlanInput]> = [
  [
    "a 10 km in 8 weeks",
    planInput(8, {
      ...fitnessOf(25),
      raceDistanceM: 10_000,
      longestRunKm: 8,
      runDays: { weekdays: [1, 3, 6], longDay: 6 },
    }),
  ],
  ["a half marathon in 16 weeks", planInput(16)],
  [
    "a marathon in 30 weeks",
    planInput(30, {
      ...fitnessOf(60),
      raceDistanceM: 42_195,
      runDays: { weekdays: [0, 1, 2, 3, 5, 6], longDay: 6 },
    }),
  ],
  ["a half marathon in 52 weeks", planInput(52)],
  ["a runner with a short history", planInput(12, newcomer)],
  [
    "a new runner",
    planInput(12, {
      ...fitnessOf(0),
      meanWeeklyLoad: null,
      firstRunDay: null,
      historyFrom: null,
      longestRunKm: 0,
      recentRuns: 0,
      raceDistanceM: 5000,
      runDays: { weekdays: [1, 3, 6], longDay: 6 },
    }),
  ],
];

const budgetsOf = ({ plan }: Rebuild): ReadonlyArray<number> =>
  Arr.map(plan.weeks, (week) => week.loadBudget);

describe("a runner who does each planned run", () => {
  it.each(RUNNERS)("gets the same plan on each Monday: %s", (_, input) => {
    const [first, ...later] = replay(input, { rebuildOn: [0], shareOf: () => 1 });
    expect(later.length).toBeGreaterThan(6);
    for (const { plan, today } of later) {
      const expected = Arr.filter(first.plan.weeks, ({ start }) => start >= today);
      expect(Arr.map(plan.weeks, (week) => shapeOf(week, today))).toEqual(
        Arr.map(expected, (week) => shapeOf(week, today)),
      );
    }
  });

  it.each(RUNNERS)("gets the same plan in the middle of a week: %s", (_, input) => {
    const [first, ...later] = replay(input, { rebuildOn: [0, 2, 3, 6], shareOf: () => 1 });
    for (const { plan, today } of later) {
      const expected = Arr.filter(first.plan.weeks, ({ start }) => start >= mondayOf(today));
      expect(
        Arr.map(plan.weeks, (week) => shapeOf(week, today)),
        `day ${today - MONDAY}`,
      ).toEqual(Arr.map(expected, (week) => shapeOf(week, today)));
    }
  });
});

/** The budgets of the weeks that a runner really got, from the first Monday on. */
const realBudgets = (rebuilds: ReadonlyArray<Rebuild>): ReadonlyArray<number> =>
  Arr.map(rebuilds, ({ plan }) => plan.weeks[0]?.loadBudget ?? 0);

/** The first week of each rebuild. */
const realWeeks = (rebuilds: ReadonlyArray<Rebuild>): ReadonlyArray<GeneratedWeek> =>
  Arr.flatMap(rebuilds, ({ plan }) => plan.weeks.slice(0, 1));

const LONG_PLANS = Arr.filter(RUNNERS, ([, input]) => (input.raceDay - MONDAY) / 7 > 15);

describe("a runner who does a part of the plan", () => {
  it.each(LONG_PLANS)("of 70 %% gets less, and the plan holds: %s", (_, input) => {
    const rebuilds = replay(input, { rebuildOn: [0], shareOf: () => 0.7 });
    const real = realBudgets(rebuilds);
    const planned = budgetsOf(rebuilds[0]);
    const loading = Arr.takeWhile(rebuilds[0].plan.weeks, ({ phase }) => phase !== "taper");
    for (const { start } of loading.slice(1)) {
      const index = (start - MONDAY) / 7;
      const share = (real[index] ?? 0) / (planned[index] ?? 1);
      expect(share, `week ${index + 1}`).toBeLessThan(0.85);
      expect(share, `week ${index + 1}`).toBeGreaterThan(0.38);
    }
    // The plan does not go down with the number of times that it is built again.
    const normal = Arr.filter(loading, ({ isDeload }) => !isDeload);
    const [halfway, last] = [normal[Math.floor(normal.length / 2)], normal.at(-1)];
    const budgetAt = (week: typeof last): number => real[((week?.start ?? 0) - MONDAY) / 7] ?? 0;
    expect(budgetAt(last)).toBeGreaterThan(budgetAt(halfway) * 0.75);
  });

  it.each(LONG_PLANS)("of 95 %% keeps the load and the long run: %s", (_, input) => {
    const rebuilds = replay(input, { rebuildOn: [0], shareOf: () => 0.95 });
    const planned = rebuilds[0].plan.weeks;
    for (const [index, { plan }] of rebuilds.entries()) {
      const { loadBudget, longRunKm } = planned[index] ?? { loadBudget: 0, longRunKm: 0 };
      const [week] = plan.weeks;
      expect(week?.loadBudget).toBeGreaterThanOrEqual(Math.floor(loadBudget * 0.95));
      expect(week?.longRunKm).toBeGreaterThanOrEqual(longRunKm - 1);
    }
  });

  it("of more than 100 % does not raise the load that the plan asks for", () => {
    const [, input] = RUNNERS[3] ?? expect.unreachable();
    const rebuilds = replay(input, { rebuildOn: [0], shareOf: () => 1.2 });
    const [first] = rebuilds;
    for (const { plan, today } of rebuilds) {
      const planned = Arr.filter(first.plan.weeks, ({ start }) => start >= today);
      expect(budgetsOf({ plan, today })).toEqual(Arr.map(planned, (week) => week.loadBudget));
    }
  });

  it("goes back to the full plan after 2 short weeks", () => {
    const rebuilds = replay(planInput(52), {
      rebuildOn: [0],
      shareOf: ({ day }) =>
        day < MONDAY + 7 ? 0.6 : day >= MONDAY + 70 && day < MONDAY + 77 ? 0.7 : 1,
    });
    const full = budgetsOf(rebuilds[0]);
    const shares = Arr.map(realBudgets(rebuilds), (load, week) => load / (full[week] ?? 1));
    expect(shares[1]).toBeCloseTo(0.8, 1);
    expect(shares[9]).toBeGreaterThan(0.95);
    expect(shares[11]).toBeLessThan(0.9);
    expect(shares[20]).toBeGreaterThan(0.95);
  });

  it.each(LONG_PLANS)("goes on from the real training after 3 weeks off: %s", (_, input) => {
    const rebuilds = replay(input, {
      rebuildOn: [0],
      shareOf: ({ day }) => (day >= MONDAY + 21 && day < MONDAY + 42 ? 0 : 1),
    });
    const { weeks } = (rebuilds[6] ?? rebuilds[0]).plan;
    const [week = expect.unreachable(), ...others] = weeks;
    expect(week.loadBudget).toBeLessThan((realBudgets(rebuilds)[2] ?? 0) * 0.6);
    expect(week.loadBudget).toBeGreaterThan((realBudgets(rebuilds)[2] ?? 0) * 0.45);
    expect(week.runs.length).toBeGreaterThan(0);
    expect(Arr.some(week.runs, (run) => isHardTemplate(run.templateId))).toBe(false);
    expect(Math.max(...Arr.map(weeks, ({ fitnessRise }) => fitnessRise))).toBeLessThanOrEqual(5);
    // The new plan is the plan of the next weeks.
    const next = (rebuilds[7] ?? rebuilds[0]).plan.weeks;
    expect(Arr.map(next, (each) => shapeOf(each, 0))).toEqual(
      Arr.map(others, (each) => shapeOf(each, 0)),
    );
  });
});

describe("the way back after missed weeks", () => {
  const YEAR = planInput(52);
  /** The runner misses `count` weeks from week 4 on. */
  const missing = (
    count: number,
    rebuildOn: ReadonlyArray<number> = [0],
  ): ReturnType<typeof replay> =>
    replay(YEAR, {
      rebuildOn,
      shareOf: ({ day }) => (day >= MONDAY + 21 && day < MONDAY + 21 + count * 7 ? 0 : 1),
    });
  const full = budgetsOf(missing(0)[0]);

  it("rises 10 % and 2 km a week at most, up to the full plan", () => {
    const back = realWeeks(missing(3)).slice(6);
    const normal = Arr.filter(back.slice(0, -3), ({ isDeload }) => !isDeload);
    for (const [index, { loadBudget, longRunKm }] of normal.slice(1).entries()) {
      const before = normal[index] ?? { loadBudget: 0, longRunKm: 0 };
      expect(loadBudget).toBeLessThanOrEqual(before.loadBudget * 1.1 + 1);
      expect(longRunKm).toBeLessThanOrEqual(before.longRunKm + 2);
    }
    expect(back[14]?.loadBudget).toBe(full[20]);
  });

  it("is the same plan on each day of a rebuild", () => {
    const [, ...later] = Arr.dropWhile(missing(3, [0, 2, 4]), ({ today }) => today < MONDAY + 42);
    const first = missing(3)[6] ?? expect.unreachable();
    for (const { plan, today } of later) {
      const expected = Arr.filter(first.plan.weeks, ({ start }) => start >= mondayOf(today));
      expect(Arr.map(plan.weeks, (week) => shapeOf(week, today))).toEqual(
        Arr.map(expected, (week) => shapeOf(week, today)),
      );
    }
  });

  it("starts lower and gives less in all after more missed weeks", () => {
    const loads = Arr.map([0, 1, 2, 3, 4, 6, 12], (count) => {
      const weeks = Arr.map(realWeeks(missing(count)), ({ loadBudget }) => loadBudget);
      const first = (weeks[3 + count] ?? 0) / (full[3 + count] ?? 1);
      return { first, sum: Arr.reduce(weeks.slice(3 + count), 0, (total, load) => total + load) };
    });
    for (const [index, { first, sum }] of loads.slice(1).entries()) {
      expect(first).toBeLessThanOrEqual(loads[index]?.first ?? 0);
      expect(sum).toBeLessThan(loads[index]?.sum ?? 0);
    }
  });

  it("starts from the real training again when older runs arrive", () => {
    const from = MONDAY + 56;
    const rebuilds = replay(YEAR, {
      rebuildOn: [0],
      shareOf: ({ day }) => (day >= MONDAY + 21 && day < MONDAY + 42 ? 0 : 1),
      changesOn: (today) =>
        today >= from ? { historyFrom: MONDAY - 800, firstRunDay: MONDAY - 800 } : {},
    });
    const [before, after] = [rebuilds[7], rebuilds[8]];
    expect(before?.plan.course.startMonday).toBe(MONDAY);
    expect(after?.plan.course.startMonday).toBe(from);
    expect(after?.plan.weeks[0]?.loadBudget).toBeLessThan((full[8] ?? 0) * 0.8);
  });

  it("counts a missed deload week as a missed week", () => {
    const deload = Arr.takeWhile(missing(0)[0].plan.weeks, ({ isDeload }) => !isDeload).length;
    const weeks = realWeeks(
      replay(YEAR, {
        rebuildOn: [0],
        shareOf: ({ day }) => (Math.floor((day - MONDAY) / 7) === deload ? 0 : 1),
      }),
    );
    const share = (weeks[deload + 1]?.loadBudget ?? 0) / (full[deload + 1] ?? 1);
    expect(share).toBeCloseTo(0.8, 1);
  });

  it("does not slide down for a runner who does 40 to 85 % in turn", () => {
    const shares = [0.7, 0.4, 0.85, 0.7, 0.6, 0.8];
    const weeks = realWeeks(
      replay(YEAR, {
        rebuildOn: [0],
        shareOf: ({ day }) => shares[Math.floor((day - MONDAY) / 7) % 6] ?? 1,
      }),
    );
    for (const [index, { loadBudget }] of weeks.slice(0, -3).entries()) {
      const part = loadBudget / (full[index] ?? 1);
      expect(part, `week ${index + 1}`).toBeGreaterThan(0.5);
      expect(index < 6 ? 0 : part, `week ${index + 1}`).toBeLessThan(0.9);
    }
  });
});

describe("a runner with an illness", () => {
  const illness = {
    kind: "illness" as const,
    startDate: formatEpochDayToIsoDate(MONDAY + 30),
    endDate: formatEpochDayToIsoDate(MONDAY + 41),
    capacityPct: 0,
  };
  const isIll = ({ day }: { readonly day: number }): boolean =>
    day >= MONDAY + 30 && day <= MONDAY + 41;

  it.each([
    ["on its first day", MONDAY + 28],
    ["after it", MONDAY + 42],
  ])("goes on with the plan when they enter it %s", (_, from) => {
    const rebuilds = replay(planInput(16), {
      rebuildOn: [0],
      shareOf: (run) => (isIll(run) ? 0 : 1),
      adaptationsOn: (today) => (today >= from ? [illness] : []),
    });
    // One week of the 12 days is over before the plan goes down, and the week after starts at 70 %.
    const full = budgetsOf(rebuilds[0]);
    const shares = Arr.map(realBudgets(rebuilds), (load, week) => load / (full[week] ?? 1));
    expect(shares[6]).toBeGreaterThan(0.5);
    expect(shares[6]).toBeLessThanOrEqual(0.7);
    expect(shares[10]).toBeGreaterThan(0.95);
  });
});
