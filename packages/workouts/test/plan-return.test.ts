import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import type { CourseWeek } from "../src/generate/Course.ts";
import type { GeneratedRun, PlanInput } from "../src/generate/Plan.ts";
import { isHardTemplate, isLongSlot, MONDAY, planInput } from "./support/generation.ts";
import { type Rebuild, replay, shapeOf } from "./support/replay.ts";

/** The load of a week and the longest run of the runner before the break. */
const LOAD = 315;
const LONG_KM = 14;

const mondayAt = (week: number): number => MONDAY + week * 7;

/** No run in the weeks from `from` up to `to`, counted from 0. */
const breakOf =
  (from: number, to: number) =>
  ({ day }: Pick<GeneratedRun, "day">): boolean =>
    day >= mondayAt(from) && day < mondayAt(to);

const firstBreak = breakOf(3, 6);

/** The week of today in each Monday rebuild. */
const weeksDone = (rebuilds: ReadonlyArray<Rebuild>): ReadonlyArray<CourseWeek> =>
  Arr.flatMap(rebuilds, ({ plan, today }) =>
    Arr.filter(plan.course.weeks, ({ start }) => start === today),
  );

const restartedAt = (rebuilds: ReadonlyArray<Rebuild>, week: number): Rebuild =>
  rebuilds[week] ?? expect.unreachable();

/** The highest load of a week more than 24 weeks before the race. */
const highestHeld = ({ plan }: Rebuild): number =>
  Math.max(...Arr.map(plan.weeks.slice(0, -24), (week) => week.loadBudget));

const longestHeld = ({ plan }: Rebuild): number =>
  Math.max(...Arr.map(plan.weeks.slice(0, -24), (week) => week.longRunKm));

/** The state at the start of the first week of a course. */
const startOf = ({ plan: { course } }: Rebuild): CourseWeek =>
  Arr.findFirst(course.weeks, ({ start }) => start === course.startMonday).pipe(
    Option.getOrElse(() => expect.unreachable()),
  );

/** Each later rebuild gives the rest of the plan of `first`. */
const expectSamePlan = (first: Rebuild, later: ReadonlyArray<Rebuild>): void => {
  for (const { plan, today } of later) {
    const expected = Arr.filter(first.plan.weeks, ({ start }) => start > today - 7);
    expect(Arr.map(plan.weeks, (week) => shapeOf(week, today))).toEqual(
      Arr.map(expected, (week) => shapeOf(week, today)),
    );
  }
};

/** A year to the race. */
const YEAR = planInput(52);

describe("a runner who comes back from a break", () => {
  const rebuilds = replay(YEAR, {
    rebuildOn: [0],
    shareOf: (run) => (firstBreak(run) ? 0 : 1),
  });
  const restart = restartedAt(rebuilds, 6);

  it("starts at 80 % of the load that holds the fitness", () => {
    const { course, weeks } = restart.plan;
    expect(course.startMonday).toBe(mondayAt(6));
    // 3 weeks without a run bring the fitness from 44.7 to 27.1.
    const fitness = 44.7 * Math.exp(-21 / 42);
    expect((weeks[0]?.loadBudget ?? 0) / (0.8 * 7 * fitness)).toBeCloseTo(1, 1);
    expect(weeks[0]?.loadBudget).toBe(Math.floor(startOf(restart).normalLoad));
  });

  it("rises by at most 10 % for each normal week, back to the load before the break", () => {
    const normal = Arr.filter(restart.plan.weeks, ({ isDeload }) => !isDeload);
    const way = Arr.takeWhile(normal, (week) => week.loadBudget < LOAD * 0.95);
    expect(way.length).toBeLessThan(10);
    for (const [index, { loadBudget }] of way.slice(1).entries()) {
      const before = way[index]?.loadBudget ?? 0;
      expect(loadBudget, `normal week ${index + 2}`).toBeLessThanOrEqual(before * 1.1);
      expect(loadBudget, `normal week ${index + 2}`).toBeGreaterThan(before);
    }
    expect(highestHeld(restart)).toBe(LOAD);
  });

  it("holds at the load before the break until 24 weeks before the race", () => {
    const course = {
      ...restart.plan.course,
      startMonday: MONDAY,
      weeks: [{ ...startOf(restart), start: MONDAY - 7, planned: 200 }],
      gap: {
        level: { normalLoad: 200, highestLoad: 200, lastKm: 12, highestKm: 12 },
        since: MONDAY - 21,
        missed: [MONDAY - 7],
        from: MONDAY,
      },
    };
    const low = planInput(60, {
      meanWeeklyLoad: 80,
      weekEndFitness: [27, 23, 19, 17],
      longestRunKm: 0,
      course,
    });
    const [back] = replay(low, { rebuildOn: [], shareOf: () => 1 });
    expect(highestHeld(back)).toBe(200);
    const atLevel = Arr.filter(back.plan.weeks.slice(0, -24), (week) => week.loadBudget === 200);
    expect(atLevel.length).toBeGreaterThan(5);
  });

  it("gets the long run back in steps of 2 km at most", () => {
    const full = Arr.filter(restart.plan.weeks.slice(0, 22), ({ isDeload }) => !isDeload);
    for (const [index, { longRunKm }] of full.slice(1).entries()) {
      expect(longRunKm - (full[index]?.longRunKm ?? 0)).toBeLessThanOrEqual(2);
    }
    expect(longestHeld(restart)).toBeGreaterThanOrEqual(LONG_KM);
  });

  it("keeps both limits on fitness, and waits 3 weeks with the hard runs", () => {
    const rises = Arr.map(restart.plan.weeks, ({ fitnessRise }) => fitnessRise);
    expect(Math.max(...rises)).toBeLessThanOrEqual(5);
    for (const index of rises.keys()) {
      const fourWeeks = Arr.reduce(rises.slice(index, index + 4), 0, (sum, rise) => sum + rise);
      expect(fourWeeks).toBeLessThanOrEqual(18);
    }
    const early = Arr.flatMap(restart.plan.weeks.slice(0, 3), ({ runs }) => runs);
    expect(Arr.some(early, ({ templateId }) => isHardTemplate(templateId))).toBe(false);
  });

  it("gets the same plan on each Monday after the restart", () => {
    expectSamePlan(restart, rebuilds.slice(7));
  });

  it("gets the same plan in the middle of a week after the restart", () => {
    const daily = replay(YEAR, {
      rebuildOn: [0, 2, 4],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
    });
    expectSamePlan(
      restart,
      Arr.filter(daily, ({ today }) => today > mondayAt(6)),
    );
  });
});

/** The replay of a runner who misses `weeks` weeks from week 4 on, and the first plan after them. */
const after = (
  weeks: number,
  input: PlanInput = YEAR,
): { readonly all: ReadonlyArray<Rebuild>; readonly first: Rebuild } => {
  const isOff = breakOf(3, 3 + weeks);
  const all = replay(input, { rebuildOn: [0], shareOf: (run) => (isOff(run) ? 0 : 1) });
  return { all, first: restartedAt(all, 3 + weeks) };
};

const hardRunsIn = ({ plan }: Rebuild): number =>
  Arr.filter(plan.weeks[0]?.runs ?? [], ({ templateId }) => isHardTemplate(templateId)).length;

describe("the number of missed weeks", () => {
  it.each([1, 2, 3, 4, 6, 12])("of %i gives a way back that keeps each limit", (weeks) => {
    const { all, first } = after(weeks);
    const { course, weeks: planned } = first.plan;
    // The run days and the base for hard runs start again after 3 weeks.
    expect(course.startMonday).toBe(weeks < 3 ? MONDAY : first.today);
    expect(course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
    expect(course.gap?.missed).toEqual(Arr.makeBy(weeks, (index) => mondayAt(3 + index)));
    expect(Math.max(...Arr.map(planned, (week) => week.loadBudget))).toBeGreaterThan(LOAD);
    expect(Math.max(...Arr.map(planned, (week) => week.fitnessRise))).toBeLessThanOrEqual(5);
    const full = Arr.filter(planned.slice(0, -3), ({ isDeload }) => !isDeload);
    for (const [index, { longRunKm, start }] of full.slice(1).entries()) {
      expect(longRunKm - (full[index]?.longRunKm ?? 0), `${start}`).toBeLessThanOrEqual(2);
    }
    for (const { loadBudget, runs } of planned.slice(0, -1)) {
      const long = Arr.filter(runs, isLongSlot);
      expect(Math.max(0, ...Arr.map(long, ({ load }) => load))).toBeLessThanOrEqual(
        loadBudget * 0.5 + 1,
      );
    }
    expectSamePlan(first, all.slice(4 + weeks));
  });

  /** The plans of more and more missed weeks, in order. */
  const inOrder = (input: PlanInput): ReadonlyArray<ReadonlyArray<Rebuild>> =>
    Arr.map([0, 1, 2, 3, 4, 6, 12], (weeks) => after(weeks, input).all);

  it.each([
    ["a half marathon in 52 weeks", YEAR],
    [
      "a marathon in 45 weeks",
      planInput(45, {
        weekEndFitness: [60, 60, 60, 60],
        meanWeeklyLoad: 420,
        raceDistanceM: 42_195,
        runDays: { weekdays: [0, 1, 2, 3, 5, 6], longDay: 6 },
      }),
    ],
    [
      "a 10 km in 30 weeks",
      planInput(30, {
        weekEndFitness: [25, 25, 25, 25],
        meanWeeklyLoad: 175,
        raceDistanceM: 10_000,
        longestRunKm: 8,
        runDays: { weekdays: [1, 3, 6], longDay: 6 },
      }),
    ],
  ])("never gives more load after more of them: %s", (_, input) => {
    const plans = inOrder(input);
    const level = input.meanWeeklyLoad ?? 0;
    const weeks = Arr.map(plans, (all) =>
      Arr.map(weeksDone(all), ({ budget, normalLoad }) => ({ budget, normalLoad })),
    );
    for (const [index, more] of weeks.slice(1).entries()) {
      const less = weeks[index] ?? [];
      const sums = { less: 0, more: 0 };
      for (const [at, { budget }] of more.entries()) {
        const other = less[at] ?? { budget: 0, normalLoad: 0 };
        // The runs of a week do not always fill its load. A week that a runner with less
        // training fills with easy runs can then be above one with a hard run, up to the asked load.
        const most = Math.max(other.budget * 1.03, other.normalLoad * 1.06);
        expect(budget, `week ${at + 1}, step ${index + 1}`).toBeLessThanOrEqual(most);
        sums.less += other.budget;
        sums.more += budget;
        expect(sums.more, `up to week ${at + 1}, step ${index + 1}`).toBeLessThanOrEqual(sums.less);
      }
    }
    const back = Arr.map(weeks, (all) => {
      const isLower = Arr.map(all, ({ normalLoad }) => normalLoad < level * 0.99);
      return isLower.lastIndexOf(true);
    });
    expect(back).toEqual(Arr.sort(back, Order.Number));
    expect(back[0]).toBe(-1);
    expect(back[1]).toBeGreaterThan(3);
  });

  it("gives a first long run of 11/12 for one week, 75 % for 3 and 8 km after many", () => {
    const firstLong = (weeks: number): number =>
      Arr.findFirst(after(weeks).first.plan.weeks, ({ isDeload }) => !isDeload).pipe(
        Option.match({ onNone: () => 0, onSome: ({ longRunKm }) => longRunKm }),
      );
    // 50 % of the week load gives less than 8 km after 6 weeks.
    expect(Arr.map([1, 2, 3, 6], firstLong)).toEqual([12, 11, 10, 7]);
  });

  it("gives no wait for hard runs after 1 week, 2 weeks after 2 and 3 after 3", () => {
    const waits = Arr.map([1, 2, 3], (weeks) => {
      const { all } = after(weeks);
      return Arr.takeWhile(all.slice(3 + weeks), (each) => hardRunsIn(each) === 0).length;
    });
    expect(waits).toEqual([0, 2, 3]);
  });

  it("treats a missed deload week as a missed week", () => {
    // Week 6 is a deload week.
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (breakOf(5, 6)(run) ? 0 : 1),
    });
    const first = restartedAt(all, 6);
    expect(first.plan.course.gap?.missed).toEqual([mondayAt(5)]);
    expect(first.plan.weeks[0]?.loadBudget).toBeGreaterThan(LOAD * 0.65);
    expect(first.plan.weeks[0]?.loadBudget).toBeLessThan(LOAD);
    expectSamePlan(first, all.slice(7));
    expect(weeksDone(all)[12]?.normalLoad).toBeCloseTo(LOAD, 0);
  });

  it("keeps the level for one missed week on the way back", () => {
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) || breakOf(10, 11)(run) ? 0 : 1),
    });
    const [without, first] = [after(3).all[11], restartedAt(all, 11)];
    expect(first.plan.course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
    expect(first.plan.course.gap?.missed).toEqual([mondayAt(10)]);
    expect(first.plan.weeks[0]?.loadBudget).toBeLessThan(without?.plan.weeks[0]?.loadBudget ?? 0);
    expectSamePlan(first, all.slice(12));
  });

  it("goes back at once when a late recording fills the missed week", () => {
    const fill =
      (from: number, filled: ReadonlyArray<number>) =>
      (today: number, { past }: PlanInput): Partial<PlanInput> =>
        today < from
          ? {}
          : {
              past: Arr.map(past, (week) =>
                Arr.contains(filled, week.start) ? { ...week, load: LOAD, longestKm: 14 } : week,
              ),
            };
    const isOff = breakOf(3, 4);
    const one = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (isOff(run) ? 0 : 1),
      changesOn: fill(mondayAt(6), [mondayAt(3)]),
    });
    expect(restartedAt(one, 5).plan.course.gap).toBeDefined();
    expect(restartedAt(one, 6).plan.course.gap).toBeUndefined();
    expect(restartedAt(one, 6).plan.weeks[0]?.loadBudget).toBe(LOAD);
    expectSamePlan(restartedAt(one, 6), one.slice(7));

    // After 3 weeks off, one filled week leaves a gap of 2.
    const long = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
      changesOn: fill(mondayAt(7), [mondayAt(3)]),
    });
    expect(restartedAt(long, 7).plan.course.gap?.missed).toEqual([mondayAt(4), mondayAt(5)]);
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
      changesOn: fill(mondayAt(7), [mondayAt(3), mondayAt(4), mondayAt(5)]),
    });
    expect(restartedAt(all, 7).plan.course.gap).toBeUndefined();
    expect(weeksDone(all)[7]?.normalLoad).toBeCloseTo(LOAD, 6);
  });

  it("goes back at once when the runner enters an illness for the missed weeks later", () => {
    const illness = {
      kind: "illness" as const,
      startDate: formatEpochDayToIsoDate(mondayAt(3)),
      endDate: formatEpochDayToIsoDate(mondayAt(5) - 1),
      capacityPct: 0,
    };
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (breakOf(3, 5)(run) ? 0 : 1),
      adaptationsOn: (today) => (today >= mondayAt(7) ? [illness] : []),
    });
    expect(restartedAt(all, 6).plan.course.gap?.missed.length).toBe(2);
    expect(restartedAt(all, 7).plan.course.gap).toBeUndefined();
    expect(weeksDone(all)[7]?.normalLoad).toBeCloseTo(LOAD, 6);
  });
});

describe("a runner who does less than planned and misses weeks", () => {
  /** Week 4 is missed. The other weeks get a share. */
  const mixed = (share: number): ReadonlyArray<Rebuild> =>
    replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (breakOf(3, 4)(run) ? 0 : share),
    });

  it("goes back to the part that they do in the other weeks", () => {
    const all = mixed(0.7);
    const { cut, gap } = restartedAt(all, 4).plan.course;
    expect(cut?.share).toBeCloseTo(0.7, 6);
    expect(gap?.level.normalLoad).toBeCloseTo(LOAD * 0.7, -1);
    const later = Arr.map(weeksDone(all).slice(4, 28), (week) => week.normalLoad);
    expect(Math.max(...later)).toBeLessThanOrEqual(LOAD * 0.7 + 1);
    expect(Math.min(...later.slice(8))).toBeGreaterThan(LOAD * 0.5);
  });

  it("does not go down with each missed week when the other weeks are at about 70 %", () => {
    const shares = [0.7, 0.4, 0.85, 0.7, 0.6, 0.8];
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: ({ day }) => shares[Math.floor((day - MONDAY) / 7) % 6] ?? 0.7,
    });
    const loads = Arr.map(weeksDone(all).slice(2, 28), (week) => week.normalLoad);
    expect(Math.max(...loads)).toBeLessThan(LOAD * 0.75);
    expect(Math.min(...loads)).toBeGreaterThan(LOAD * 0.4);
  });

  it("does not start above the level after weeks with more load than planned", () => {
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (breakOf(4, 5)(run) ? 0 : 1.5),
    });
    const { gap } = restartedAt(all, 5).plan.course;
    expect(gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
    expect(weeksDone(all)[5]?.normalLoad).toBeLessThanOrEqual(LOAD);
  });

  it("goes back to the full level when the other weeks are as planned", () => {
    const all = mixed(0.92);
    expect(restartedAt(all, 4).plan.course.cut).toBeUndefined();
    expect(restartedAt(all, 4).plan.course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
  });

  it("gets a plan that holds, without a gap, from 55 to 85 % in turn", () => {
    const shares = [0.7, 0.55, 0.85, 0.7, 0.6, 0.8];
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: ({ day }) => shares[Math.floor((day - MONDAY) / 7) % 6] ?? 0.7,
    });
    const loads = Arr.map(weeksDone(all).slice(4, 28), (week) => week.normalLoad);
    for (const { plan } of all) {
      expect(plan.course.gap).toBeUndefined();
    }
    for (const [index, load] of loads.slice(1).entries()) {
      expect(load).toBeLessThanOrEqual((loads[index] ?? 0) + 1);
    }
    expect(Math.min(...loads)).toBeGreaterThan(LOAD * 0.5);
  });
});

describe("other reasons for a way back", () => {
  it("counts after an illness, and the weeks after an illness stay lighter", () => {
    const illness = {
      kind: "illness" as const,
      startDate: formatEpochDayToIsoDate(mondayAt(3)),
      endDate: formatEpochDayToIsoDate(mondayAt(5) - 1),
      capacityPct: 0,
    };
    const isOff = breakOf(3, 8);
    const all = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (isOff(run) ? 0 : 1),
      adaptationsOn: () => [illness],
    });
    const { course, weeks } = restartedAt(all, 8).plan;
    expect(course.startMonday).toBe(mondayAt(8));
    expect(course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
    expect(weeks[0]?.loadBudget).toBeLessThan(LOAD * 0.5);
    // An illness at the start of the way back takes its part from the first week.
    const ill = {
      ...illness,
      startDate: formatEpochDayToIsoDate(mondayAt(6)),
      endDate: formatEpochDayToIsoDate(mondayAt(6) + 2),
    };
    const late = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
      adaptationsOn: (today) => (today >= mondayAt(6) ? [ill] : []),
    });
    const back = restartedAt(late, 6).plan;
    expect(back.course.startMonday).toBe(mondayAt(6));
    expect(back.weeks[0]?.loadBudget).toBeLessThanOrEqual(
      startOf(restartedAt(late, 6)).normalLoad * (4 / 7),
    );
  });

  it("does not raise a short history faster than a first plan does", () => {
    const short = planInput(52, {
      firstRunDay: MONDAY - 21,
      meanWeeklyLoad: 300,
      weekEndFitness: [0, 6.6, 12, 16.9],
    });
    const all = replay(short, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
    });
    const { course, weeks } = restartedAt(all, 6).plan;
    expect(course.gap?.level.normalLoad).toBe(300);
    const { normalLoad } = startOf(restartedAt(all, 6));
    expect(normalLoad).toBeLessThan(300 * 0.35);
    // The history is short up to day 70, the first week of the way back is on day 63.
    expect(weeks[0]?.loadBudget).toBe(Math.floor(normalLoad));
  });
});

describe("the level before a break", () => {
  it("is absent without a break", () => {
    for (const share of [1, 0.95, 0.7]) {
      for (const { plan } of replay(YEAR, { rebuildOn: [0], shareOf: () => share })) {
        expect(plan.course.gap).toBeUndefined();
      }
    }
  });

  it("stays after a second break during the return", () => {
    const secondBreak = breakOf(16, 19);
    const rebuilds = replay(planInput(60), {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) || secondBreak(run) ? 0 : 1),
    });
    const second = restartedAt(rebuilds, 19);
    const { course } = second.plan;
    expect(startOf(second).normalLoad).toBeLessThan(startOf(restartedAt(rebuilds, 6)).normalLoad);
    expectSamePlan(second, rebuilds.slice(20));
    expect(course.startMonday).toBe(mondayAt(19));
    expect(course.gap?.since).toBe(mondayAt(3));
    expect(course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
  });

  it("goes away 26 weeks after the last week at it", () => {
    // The runner does 60 % for half a year, then stops.
    const stop = breakOf(30, 33);
    const rebuilds = replay(planInput(80), {
      rebuildOn: [0],
      shareOf: (run) => (stop(run) ? 0 : 0.6),
    });
    const { course } = restartedAt(rebuilds, 33).plan;
    expect(course.startMonday).toBe(mondayAt(33));
    expect(course.gap?.level.normalLoad).toBeLessThan(LOAD * 0.7);
    expect(course.gap?.level.normalLoad).toBeGreaterThan(80);
  });

  it("is not a load that the plan asked for and the runner never did", () => {
    // The plan rises for 16 weeks. The runner stays at 60 % of it.
    const stop = breakOf(12, 15);
    const input = planInput(24, { raceDistanceM: 42_195 });
    const rebuilds = replay(input, {
      rebuildOn: [],
      shareOf: (run) => (stop(run) ? 0 : 0.6),
    });
    const planned = Math.max(...Arr.map(weeksDone(rebuilds), (week) => week.normalLoad));
    const late = replay(input, {
      rebuildOn: [0],
      shareOf: (run) => (stop(run) ? 0 : 0.6),
    });
    const restart = Arr.findFirst(late, ({ plan }) => plan.course.startMonday > MONDAY);
    expect(restart._tag).toBe("Some");
    if (restart._tag === "Some") {
      expect(restart.value.plan.course.gap?.level.normalLoad).toBeLessThanOrEqual(
        Math.max(LOAD, planned * 0.6),
      );
    }
  });

  it("gets the part that a runner does in the return", () => {
    const rebuilds = replay(planInput(80), {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : run.day < mondayAt(6) ? 1 : 0.7),
    });
    const { cut, gap } = restartedAt(rebuilds, 55).plan.course;
    expect(cut?.share).toBeLessThan(0.75);
    expect(gap?.level.normalLoad).toBeCloseTo(LOAD * (cut?.share ?? 1), 6);
    // The limit on the rise of fitness reads the real training, so it can stop the way back earlier.
    const highest = Math.max(
      ...Arr.map(weeksDone(rebuilds).slice(6, 56), (week) => week.normalLoad),
    );
    expect(highest).toBeLessThanOrEqual(LOAD * (cut?.share ?? 1) + 1e-6);
    expect(highest).toBeGreaterThan(80 * 2);
  });

  it("goes down with a plan that a runner holds for 4 weeks", () => {
    const rebuilds = replay(planInput(80), {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : breakOf(8, 10)(run) ? 0.6 : 1),
    });
    const lowest = Math.min(
      ...Arr.map(rebuilds.slice(6), ({ plan }) => plan.course.cut?.share ?? 1),
    );
    const { cut, gap } = restartedAt(rebuilds, 20).plan.course;
    expect(cut).toBeUndefined();
    expect(lowest).toBeLessThan(0.9);
    expect(gap?.level.normalLoad).toBeCloseTo(LOAD * lowest, 6);
  });

  it("stays when older runs arrive during the return, and does not come from them", () => {
    const older = (from: number) => (today: number) =>
      today >= from ? { historyFrom: MONDAY - 800, firstRunDay: MONDAY - 800 } : {};
    const inReturn = replay(YEAR, {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
      changesOn: older(mondayAt(12)),
    });
    const { course } = restartedAt(inReturn, 12).plan;
    expect(course.startMonday).toBe(mondayAt(12));
    expect(course.gap).toEqual(restartedAt(inReturn, 6).plan.course.gap);

    const steady = replay(YEAR, {
      rebuildOn: [0],
      shareOf: () => 1,
      changesOn: older(mondayAt(12)),
    });
    const other = restartedAt(steady, 12).plan.course;
    expect(other.startMonday).toBe(mondayAt(12));
    expect(other.gap).toBeUndefined();
  });

  const otherRace =
    (from: number) =>
    (today: number): Partial<PlanInput> =>
      today === from ? { isSameRace: false, firstMonday: from, raceDistanceM: 10_000 } : {};

  it("stays when the race changes after the break", () => {
    for (const week of [6, 9]) {
      const rebuilds = replay(YEAR, {
        rebuildOn: [0],
        shareOf: (run) => (firstBreak(run) ? 0 : 1),
        changesOn: otherRace(mondayAt(week)),
      });
      const { course } = restartedAt(rebuilds, week).plan;
      expect(course.startMonday).toBe(mondayAt(week));
      expect(course.gap?.level.normalLoad).toBeCloseTo(LOAD, 6);
    }
  });

  it("is absent when the race changes without a break", () => {
    const rebuilds = replay(YEAR, {
      rebuildOn: [0],
      shareOf: () => 1,
      changesOn: otherRace(mondayAt(8)),
    });
    const { course } = restartedAt(rebuilds, 8).plan;
    expect(course.startMonday).toBe(mondayAt(8));
    expect(course.gap).toBeUndefined();
  });
});
