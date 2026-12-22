import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import type { CourseWeek } from "../src/generate/Course.ts";
import type { GeneratedRun, PlanInput } from "../src/generate/Plan.ts";
import { isHardTemplate, MONDAY, planInput } from "./support/generation.ts";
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

/** A year to the race. After the break there are 46 weeks, or 66 with `long`. */
const YEAR = planInput(52);

describe("a runner who comes back from a break", () => {
  const rebuilds = replay(YEAR, {
    rebuildOn: [0],
    shareOf: (run) => (firstBreak(run) ? 0 : 1),
  });
  const restart = restartedAt(rebuilds, 6);

  it("starts from the real training", () => {
    expect(restart.plan.course.startMonday).toBe(mondayAt(6));
    expect(restart.plan.weeks[0]?.loadBudget).toBeLessThan(LOAD * 0.35);
  });

  it("rises by at most 6 % for each normal week, back to the load before the break", () => {
    const normal = Arr.filter(restart.plan.weeks, ({ isDeload }) => !isDeload);
    const way = Arr.takeWhile(normal, (week) => week.loadBudget < LOAD * 0.95);
    expect(way.length).toBeLessThan(26);
    for (const [index, { loadBudget }] of way.slice(1).entries()) {
      const before = way[index]?.loadBudget ?? 0;
      expect(loadBudget, `normal week ${index + 2}`).toBeLessThanOrEqual(before * 1.06);
      expect(loadBudget, `normal week ${index + 2}`).toBeGreaterThanOrEqual(before);
    }
    // 80 a week needs 24 normal weeks for 315. Only 22 weeks are more than 24 weeks before the race.
    expect(highestHeld(restart)).toBeGreaterThan(80 * 1.06 ** 14);
  });

  it("holds at the load before the break until 24 weeks before the race", () => {
    const course = {
      ...restart.plan.course,
      startMonday: MONDAY,
      weeks: [],
      earlier: { normalLoad: 200, longKm: 12, seen: MONDAY - 21 },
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
    for (const { plan, today } of rebuilds.slice(7)) {
      const expected = Arr.filter(restart.plan.weeks, ({ start }) => start >= today);
      expect(Arr.map(plan.weeks, (week) => shapeOf(week, today))).toEqual(
        Arr.map(expected, (week) => shapeOf(week, today)),
      );
    }
  });

  it("gets the same plan in the middle of a week after the restart", () => {
    const daily = replay(YEAR, {
      rebuildOn: [0, 2, 4],
      shareOf: (run) => (firstBreak(run) ? 0 : 1),
    });
    for (const { plan, today } of Arr.filter(daily, (each) => each.today > mondayAt(6))) {
      const expected = Arr.filter(restart.plan.weeks, ({ start }) => start > today - 7);
      expect(Arr.map(plan.weeks, (week) => shapeOf(week, today))).toEqual(
        Arr.map(expected, (week) => shapeOf(week, today)),
      );
    }
  });
});

describe("the level before a break", () => {
  it("is absent without a break", () => {
    for (const share of [1, 0.95, 0.7]) {
      for (const { plan } of replay(YEAR, { rebuildOn: [0], shareOf: () => share })) {
        expect(plan.course.earlier).toBeUndefined();
      }
    }
  });

  it("stays after a second break during the return", () => {
    const secondBreak = breakOf(16, 19);
    const rebuilds = replay(planInput(60), {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) || secondBreak(run) ? 0 : 1),
    });
    const { course } = restartedAt(rebuilds, 19).plan;
    expect(course.startMonday).toBe(mondayAt(19));
    expect(course.earlier).toEqual(restartedAt(rebuilds, 6).plan.course.earlier);
    expect(course.earlier?.normalLoad).toBeCloseTo(LOAD, 6);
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
    expect(course.earlier?.normalLoad).toBeLessThan(LOAD * 0.7);
    expect(course.earlier?.normalLoad).toBeGreaterThan(80);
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
      expect(restart.value.plan.course.earlier?.normalLoad).toBeLessThanOrEqual(
        Math.max(LOAD, planned * 0.6),
      );
    }
  });

  it("gets the part that a runner does in the return", () => {
    const rebuilds = replay(planInput(80), {
      rebuildOn: [0],
      shareOf: (run) => (firstBreak(run) ? 0 : run.day < mondayAt(6) ? 1 : 0.7),
    });
    const { cut, earlier } = restartedAt(rebuilds, 55).plan.course;
    expect(cut?.share).toBeLessThan(0.75);
    expect(earlier?.normalLoad).toBeCloseTo(LOAD, 6);
    // The limit on the rise of fitness reads the real training, so it can stop the way back earlier.
    const highest = Math.max(
      ...Arr.map(weeksDone(rebuilds).slice(6, 56), (week) => week.normalLoad),
    );
    expect(highest).toBeLessThanOrEqual(LOAD * (cut?.share ?? 1));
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
    const { cut, earlier } = restartedAt(rebuilds, 20).plan.course;
    expect(cut).toBeUndefined();
    expect(lowest).toBeLessThan(0.9);
    expect(earlier?.normalLoad).toBeCloseTo(LOAD * lowest, 6);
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
    expect(course.earlier).toEqual(restartedAt(inReturn, 6).plan.course.earlier);

    const steady = replay(YEAR, {
      rebuildOn: [0],
      shareOf: () => 1,
      changesOn: older(mondayAt(12)),
    });
    const other = restartedAt(steady, 12).plan.course;
    expect(other.startMonday).toBe(mondayAt(12));
    expect(other.earlier).toBeUndefined();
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
      expect(course.earlier?.normalLoad).toBeCloseTo(LOAD, 6);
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
    expect(course.earlier).toBeUndefined();
  });
});
