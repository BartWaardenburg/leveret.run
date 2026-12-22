import { describe, expect, it } from "@effect/vitest";
import type { PlanAdaptation } from "@leveret/contract/Plan";
import type { GeneratedWeek } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { askedAfter, askedNow, isLowerAfterMore, problemsOf } from "./support/planProperties.ts";
import {
  type Behavior,
  dateOf,
  freeRun,
  type Generation,
  MONDAY,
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
  // Seed 5302 has a week after a break in which not each run day gets a run.
  it.each([...Arr.flatMap(Arr.range(1, 15), (group) => [group * 100, group * 100 + 1]), 5302])(
    "keeps each rule: seed %i",
    (seed) => {
      expect(problemsOf(seed)).toEqual([]);
    },
  );
});

const LOADS_OF_10_KM = [
  304, 331, 221, 331, 311, 331, 227, 331, 318, 332, 254, 333, 337, 347, 275, 352, 343, 358, 294,
  358, 348, 364, 240, 80,
];

const WEEKDAYS = [
  [1, 3, 6],
  [1, 3, 5, 6],
  [1, 2, 3, 5, 6],
  [0, 1, 2, 3, 5, 6],
];

describe("a runner who does each run", () => {
  it("gets the known loads of a 10 km in 24 weeks", () => {
    const generations = simulate(runner(24, { distanceM: 10_000, load: 500 }), {
      shareOf: () => 1,
    });
    expect(Arr.map(generations, ({ week }) => week.loadBudget)).toEqual(LOADS_OF_10_KM);
  });

  it.each(
    Arr.flatMap([5000, 10_000, HALF, 42_195], (distanceM) =>
      Arr.map([150, 300, 500], (load) => [distanceM, load] as const),
    ),
  )("gets the full plan, and a long run that rises: %i m from %i a week", (distanceM, load) => {
    for (const weekdays of WEEKDAYS) {
      const generations = simulate(runner(20, { distanceM, load, weekdays }), { shareOf: () => 1 });
      const [{ plan }] = generations;
      const planned = Arr.map(generations, ({ plan: { course } }, week) => {
        const own = Arr.findFirst(course.weeks, ({ start }) => start === MONDAY + week * 7);
        return own._tag === "Some" ? [own.value.budget, own.value.planned] : [];
      });
      const full = Arr.map(plan.course.full, (week) => [week.load, week.planned]);
      expect(planned, `${weekdays.length} days`).toEqual(full);
      const loading = Arr.filter(plan.weeks.slice(0, -3), ({ isDeload }) => !isDeload);
      const longKm = Arr.map(loading, ({ longRunKm }) => longRunKm);
      expect(longKm, `${weekdays.length} days`).toEqual(Arr.sort(longKm, Order.Number));
    }
  });

  it.each([
    ["a marathon from 450 a week", 42_195, 450, 30, 301],
    ["a half marathon from 300 a week", HALF, 300, 24, 248],
  ])("gets the long run of the race with 3 run days: %s", (_, distanceM, load, km, highest) => {
    const [{ plan }] = simulate(runner(16, { distanceM, load, weekdays: [1, 3, 6] }), {
      shareOf: () => 1,
      until: 0,
    });
    const long = Math.max(...Arr.map(plan.weeks, ({ longRunKm }) => longRunKm));
    const budget = Math.max(...Arr.map(plan.weeks, ({ loadBudget }) => loadBudget));
    expect(long).toBeGreaterThanOrEqual(km);
    expect(budget).toBeGreaterThanOrEqual(highest);
  });

  it("gets the full plan after a start on a Friday", () => {
    const [first, second] = simulate(runner(12), { shareOf: () => 1, from: 4, until: 7 });
    expect(second === undefined ? 0 : askedNow(second)).toBe(first.plan.course.full[1]?.load);
  });
});

describe("a runner who misses training", () => {
  it("never gets more load for doing less of a week", () => {
    const budgets = Arr.map(
      [0, 0.1, 0.25, 0.49, 0.5, 0.7, 0.9, 1],
      (share) => lastOf(runner(6), [share], 7).week.loadBudget,
    );
    expect(budgets).toEqual(Arr.sort(budgets, Order.Number));
  });

  it("gets at most 15 percent less in a later week for more training now", () => {
    const small = runner(19, { distanceM: 5000, weekdays: [1, 3, 5, 6], load: 150 });
    const less = askedAfter(small, [180, 135, 150, 105]);
    const more = askedAfter(small, [180, 258, 150, 105]);
    expect(isLowerAfterMore(less, more)).toBe(false);
    expect(more[0]).toBeGreaterThanOrEqual(less[0] ?? 0);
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
      shareOf: (week, { day }) => (week < 2 || (day - MONDAY) % 7 === 1 ? 0 : 1),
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

  it("gets no hard run when a missed start of the week makes a break", () => {
    const who = runner(16, { weekdays: [0, 1, 2, 3, 5, 6], load: 450 });
    const didRun = (day: number): boolean => day <= 9 || day > 23;
    const { plan } = lastOf(who, [], 24, {
      shareOf: (_, { day }) => (didRun(day - MONDAY) ? 1 : 0),
      isRebuiltOn: (day) => day % 7 === 0 || day === 24,
    });
    const early = Arr.flatMap(plan.weeks.slice(0, 2), ({ runs }) => runs);
    expect(early.length).toBeGreaterThan(4);
    expect(Arr.filter(early, ({ slot }) => Str.includes(":q")(slot))).toEqual([]);
  });

  it("gets a shorter long run for each missed week", () => {
    const longKm = Arr.map(
      [0, 1, 2, 3, 4],
      (missed) =>
        lastOf(runner(24, { load: 450 }), [1, 1, 1, 1, 0, 0, 0, 0], (4 + missed) * 7).week
          .longRunKm,
    );
    // The second one is a deload week.
    expect(longKm).toEqual([18, 12, 15, 13, 11]);
  });

  it("does not raise the taper when earlier weeks arrive late", () => {
    const generations = simulate(runner(8), {
      shareOf: (week) => (week < 5 ? 0 : 1),
      extra: Arr.flatMap(Arr.range(0, 4), (week) => weekOfRuns(week, 63, 42)),
    });
    const [first = 0, second = 0, race = 0] = Arr.map(generations.slice(5), askedNow);
    expect(second).toBeLessThanOrEqual(first);
    expect(race).toBeLessThanOrEqual(second);
  });

  // After 2 missed weeks, the training of a taper week can support more than that week asked for.
  it.each([
    ["the second taper week", [1, 0, 0, 1]],
    ["the race week", [1, 1, 0, 0, 1]],
  ])("gets one load for %s from any number of generations", (_, shares) => {
    const until = shares.length * 7;
    const who = runner(6, { distanceM: 42_195, load: 250, weekdays: [0, 1, 2, 3, 5, 6] });
    const askedWith = (isRebuiltOn: (day: number) => boolean): number =>
      askedNow(
        lastOf(who, [], until, {
          shareOf: () => 0,
          extra: Arr.flatMap(shares, (share, week) => (share === 0 ? [] : weekOfRuns(week, 50))),
          isRebuiltOn,
        }),
      );
    expect(askedWith((day) => day === until)).toBe(askedWith((day) => day % 7 === 0));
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
        const share = Str.includes(":long")(slot) ? 0.6 : Str.includes(":q")(slot) ? 0.3 : 1;
        expect(load, slot).toBeLessThanOrEqual(loadBudget * share);
      }
    }
  });
});

/** The first long run after 0 to 8 weeks off, in kilometres. */
const LONG_KM_AFTER_WEEKS_OFF = [16, 14, 12, 10, 9, 7, 7, 7, 7];

describe("a runner with a new goal race after a break", () => {
  /** The new race is 30 weeks after the break. */
  const startOf = (weeksOff: number, load = 315): Generation => {
    const change = (weeksOff + 4) * 7;
    return lastOf(runner(52, { load }), [], change, {
      shareOf: (week) => (week < 4 ? 1 : 0),
      isRebuiltOn: (day) => day === change,
      raceOn: (day) => ({ weeks: day < change ? 52 : weeksOff + 34, distanceM: HALF }),
    });
  };

  it("goes back to the best 4 weeks of the last 26", () => {
    const { plan, week } = startOf(3);
    expect(week.loadBudget).toBeLessThan(180);
    expect(plan.course.level).toBeCloseTo(315, 0);
    expect(Math.max(...Arr.map(plan.weeks, ({ loadBudget }) => loadBudget))).toBeGreaterThan(250);
  });

  it("does not go back to older training", () => {
    const { plan } = startOf(30);
    expect(plan.course.level).toBe(80);
    expect(plan.weeks[0]?.loadBudget).toBe(80);
  });

  it("starts with a long run that gets shorter with each week off", () => {
    const longKm = Arr.map(Arr.range(0, 8), (weeksOff) => startOf(weeksOff, 450).week.longRunKm);
    expect(longKm).toEqual(LONG_KM_AFTER_WEEKS_OFF);
  });
});

describe("a long break", () => {
  /** The runs of a runner who trained 5 days a week, stopped, and trains again from day 0 on. */
  const generationsAfter = (idle: number): ReadonlyArray<Generation> => {
    const isRunDay = (day: number): boolean => (day + 700) % 7 < 5;
    return simulate(runner(7, { load: 0 }), {
      shareOf: () => 0,
      isRebuiltOn: (day) => day >= 7,
      until: 42,
      extra: [
        ...Arr.map(Arr.filter(Arr.range(-idle - 60, -idle - 1), isRunDay), (day) =>
          freeRun(day, 85, 14),
        ),
        ...Arr.map(Arr.filter(Arr.range(0, 42), isRunDay), (day) => freeRun(day, 80, 13, day + 1)),
      ],
    });
  };
  const firstHardDays = (idle: number): readonly [today: number, plan: number] => {
    const generations = generationsAfter(idle);
    const today = Arr.filter(generations, ({ todayWithoutRuns }) =>
      Arr.some(todayWithoutRuns().candidates, ({ rule }) => rule === "T5"),
    );
    const planned = Arr.flatMap(generations, ({ plan }) =>
      Arr.filter(
        Arr.flatMap(plan.weeks, ({ runs }) => runs),
        ({ slot }) => Str.includes(":q")(slot),
      ),
    );
    return [
      Math.min(...Arr.map(today, ({ day }) => day)),
      Math.min(...Arr.map(planned, ({ day }) => day - MONDAY)),
    ];
  };

  it.each([14, 21, 40, 45, 50, 55, 60, 100, 150, 180])(
    "of %i days gives its easy weeks, in the plan and for today",
    (idle) => {
      const [today, planned] = firstHardDays(idle);
      const easyDays = idle < 21 ? 14 : 21;
      expect(today).toBeGreaterThanOrEqual(easyDays);
      expect(today).toBeLessThanOrEqual(42);
      expect(planned).toBeGreaterThanOrEqual(easyDays);
    },
  );
});

describe("the days with a run", () => {
  it("reach 26 weeks back, further than the runs that a generation reads", () => {
    const { input } = lastOf(runner(6), [], 0);
    const first = Math.min(...input.trainedDays) - MONDAY;
    expect(first).toBeGreaterThanOrEqual(-26 * 7);
    expect(first).toBeLessThan(-25 * 7);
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
