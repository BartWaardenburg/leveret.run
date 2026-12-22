import { describe, expect, it } from "@effect/vitest";
import type { PlanAdaptation } from "@leveret/contract/Plan";
import type { GeneratedWeek } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { problemsOf } from "./support/planProperties.ts";
import {
  type Behavior,
  dateOf,
  freeRun,
  type Generation,
  type SimulatedRunner,
  simulate,
} from "./support/planSimulator.ts";

const HALF = 21_097.5;

const runner = (weeks: number, changes: Partial<SimulatedRunner> = {}): SimulatedRunner => ({
  weeks,
  distanceM: HALF,
  weekdays: [1, 2, 3, 5, 6],
  load: 315,
  speedMps: 3,
  ...changes,
});

/** The last generation of a runner who does a part of each week, and all of the weeks after them. */
const lastOf = (
  who: SimulatedRunner,
  shares: ReadonlyArray<number>,
  until: number,
  behavior: Partial<Behavior> = {},
): Generation =>
  Arr.lastNonEmpty(simulate(who, { shareOf: (week) => shares[week] ?? 1, until, ...behavior }));

const hardRuns = ({ runs }: GeneratedWeek): number =>
  Arr.filter(runs, ({ slot }) => Str.includes(":q")(slot)).length;

/** Five runs in a week, which the store can get later. */
const weekOfRuns = (week: number, load: number, knownFrom?: number) =>
  Arr.map([1, 2, 3, 5, 6], (day) => freeRun(week * 7 + day, load, load / 6, knownFrom));

describe("the plan of any runner", () => {
  it.each(Arr.flatMap(Arr.range(1, 15), (group) => [group * 100, group * 100 + 1]))(
    "keeps each rule: seed %i",
    (seed) => {
      expect(problemsOf(seed)).toEqual([]);
    },
  );
});

describe("a runner who misses training", () => {
  it("never gets more load for doing less of a week", () => {
    const budgets = Arr.map(
      [0, 0.1, 0.25, 0.49, 0.5, 0.7, 0.9, 1],
      (share) => lastOf(runner(6), [share], 7).week.loadBudget,
    );
    expect(budgets).toEqual(Arr.sort(budgets, Order.Number));
  });

  it.each([0, 1])(
    "keeps the easy weeks when the week after the first run has a share of %i",
    (share) => {
      const who = runner(8, { distanceM: 5000, weekdays: [0, 1, 2, 3, 5, 6] });
      expect(hardRuns(lastOf(who, [0, 0, 0, 1, share], 35).week)).toBe(0);
    },
  );

  it.each([
    ["at once", 0],
    ["later", 28],
  ])("gets easy weeks after an illness of 3 weeks that they enter %s", (_, from) => {
    const illness: PlanAdaptation = {
      id: "a",
      kind: "illness",
      startDate: dateOf(7),
      endDate: dateOf(27),
      capacityPct: 0,
    };
    const { input, plan } = lastOf(runner(12, { load: 420 }), [1, 0, 0, 0], 28, {
      adaptationsOn: (day) => (day >= from ? [illness] : []),
    });
    const early = Arr.filter(plan.weeks, ({ start }) => start < input.today + 14);
    expect(Arr.map(early, hardRuns)).toEqual([0, 0]);
  });

  it("gets no hard run from the suggestion of a day in the easy weeks", () => {
    const { today } = lastOf(runner(6), [0, 0], 18, {
      shareOf: (week, { day }) => (week < 2 || (day - 20_808) % 7 === 1 ? 0 : 1),
      isRebuiltOn: (day) => Arr.contains([7, 14, 18], day),
    });
    const { candidates } = today();
    expect(candidates.length).toBeGreaterThan(0);
    expect(Arr.filter(candidates, ({ rule }) => rule === "T5")).toEqual([]);
  });

  it("gets the plan of an early recording from a late one", () => {
    const budgetWith = (knownFrom: number): number =>
      lastOf(runner(12, { load: 100 }), [0, 0], 14, {
        extra: [
          freeRun(1, 50, 8),
          freeRun(4, 50, 8, knownFrom),
          freeRun(9, 35, 6),
          freeRun(12, 36, 6),
        ],
      }).week.loadBudget;
    expect(budgetWith(14)).toBe(budgetWith(4));
    expect(budgetWith(14)).toBeLessThan(120);
  });

  it("gets the same plan from a generation each Monday and from one generation", () => {
    const planWith = (isRebuiltOn: (day: number) => boolean) => {
      const { week } = lastOf(runner(6), [0, 0], 14, { extra: weekOfRuns(1, 64), isRebuiltOn });
      return [week.loadBudget, week.longRunKm];
    };
    expect(planWith((day) => day === 14)).toEqual(planWith((day) => day % 7 === 0));
  });

  it("keeps the cap of a new race when an earlier week arrives late", () => {
    const { plan } = lastOf(
      runner(8, { distanceM: 42_195, weekdays: [1, 3, 6], load: 420 }),
      [0],
      21,
      {
        raceOn: (day) =>
          day < 14 ? { weeks: 8, distanceM: 42_195 } : { weeks: 9, distanceM: 5000 },
        extra: Arr.map([1, 3, 6], (day) => freeRun(day, 100, 18, 21)),
      },
    );
    expect(Math.max(...Arr.map(plan.weeks, ({ longRunKm }) => longRunKm))).toBeLessThanOrEqual(14);
  });

  it("does not raise the second taper week when earlier weeks arrive late", () => {
    const generations = simulate(runner(6), {
      shareOf: (week) => (week === 1 || week === 2 ? 0 : 1),
      extra: [...weekOfRuns(1, 60, 28), ...weekOfRuns(2, 60, 28)],
      until: 35,
    });
    const [first = 0, second = 0, race = 0] = Arr.map(
      generations.slice(3),
      ({ week }) => week.loadBudget,
    );
    expect(second).toBeLessThanOrEqual(first);
    expect(race).toBeLessThanOrEqual(second);
  });
});

describe("a runner who always does 0.7 of the plan", () => {
  it.each([
    ["a 5 km in 18 weeks", runner(18, { distanceM: 5000, load: 175 })],
    ["a half marathon in 40 weeks", runner(40)],
  ])("gets about 0.7 of the full plan: %s", (_, who) => {
    const loadsOf = (share: number): ReadonlyArray<number> =>
      Arr.map(simulate(who, { shareOf: () => share }), ({ week }) => week.loadBudget);
    const pairs = Arr.zip(loadsOf(0.7), loadsOf(1)).slice(4, -3);
    for (const [part, full] of pairs) {
      expect(part / full).toBeGreaterThan(0.6);
      expect(part / full).toBeLessThan(0.8);
    }
  });
});

describe("the runs of a week with 3 run days", () => {
  it.each([5000, HALF])("have at most their part of the final budget: %i m", (distanceM) => {
    const [{ plan }] = simulate(runner(6, { distanceM, weekdays: [1, 3, 6] }), {
      shareOf: () => 1,
      until: 0,
    });
    for (const { loadBudget, runs } of plan.weeks) {
      for (const { load, slot } of runs) {
        const share = Str.includes(":long")(slot) ? 0.5 : Str.includes(":q")(slot) ? 0.3 : 1;
        expect(load, slot).toBeLessThanOrEqual(loadBudget * share);
      }
    }
  });
});

describe("a runner with a new goal race after a break", () => {
  const startOf = (weeksOff: number): Generation => {
    const change = (weeksOff + 4) * 7;
    return lastOf(runner(52), [1, 1, 1, 1, ...Arr.makeBy(weeksOff, () => 0)], change, {
      raceOn: (day) => ({ weeks: 52, distanceM: day < change ? HALF : 10_000 }),
    });
  };
  const highest = ({ plan }: Generation): number =>
    Math.max(...Arr.map(plan.weeks.slice(0, -24), ({ loadBudget }) => loadBudget));

  it("goes back to the best 4 weeks of the last 26", () => {
    const { week } = startOf(3);
    expect(week.loadBudget).toBeLessThan(180);
    expect(highest(startOf(3))).toBeGreaterThan(250);
  });

  it("does not go back to older training", () => {
    expect(highest(startOf(26))).toBeLessThan(120);
  });
});

describe("a runner who moves the race each week", () => {
  it("does not fill the store with old weeks", () => {
    const { plan } = lastOf(runner(12), [0], 25 * 7, {
      shareOf: () => 0,
      raceOn: (day) => ({ weeks: 12 + Math.floor(day / 7), distanceM: HALF }),
    });
    expect(plan.course.weeks.length).toBeLessThanOrEqual(plan.weeks.length + 1);
  });
});
