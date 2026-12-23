import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { planPhases, usualRunDays } from "../src/generate/Calendar.ts";
import {
  fullLongRunKm,
  longRunCapKm,
  longRunChoices,
  longRunTargetKm,
  startLongRuns,
} from "../src/generate/LongRun.ts";
import type { GeneratedRun, GeneratedWeek } from "../src/generate/Plan.ts";
import { fitnessAfter } from "@leveret/models/PlanLoad";
import { isHardTemplate, isLongSlot, MONDAY, planInput, planOf } from "./support/generation.ts";

/** The days on some weekdays in each week from `from` to `to` weeks before `MONDAY`. */
const daysOf = (weekdays: ReadonlyArray<number>, from: number, to: number): ReadonlyArray<number> =>
  Arr.flatMap(Arr.range(from, to), (back) =>
    Arr.map(weekdays, (weekday) => MONDAY - 7 * back + weekday),
  );

describe("the run days of a plan", () => {
  it("leave one day free for a runner who runs each day", () => {
    const days = daysOf([0, 1, 2, 3, 4, 5, 6], 1, 8);
    expect(usualRunDays(days, daysOf([6], 1, 8), MONDAY).weekdays).toEqual([0, 1, 2, 3, 5, 6]);
  });

  it("follow the last 8 weeks and no older one", () => {
    const usual = daysOf([0, 2, 5], 1, 8);
    const tuesdays = daysOf([1], 1, 4);
    const thursdays = daysOf([3], 5, 8);
    const older = daysOf([3], 9, 9);
    const days = [...usual, ...tuesdays, ...thursdays, ...older];
    expect(usualRunDays(days, daysOf([5], 1, 8), MONDAY).weekdays).toEqual([0, 1, 2, 5]);
  });
});

describe("the peak of a plan", () => {
  it("has 2 weeks from 8 weeks before the taper on", () => {
    const peakOf = (weeks: number): number =>
      Arr.filter(planPhases(weeks, 10_000), (phase) => phase === "peak").length;
    expect([peakOf(9), peakOf(10)]).toEqual([1, 2]);
  });
});

describe("the dates of a plan", () => {
  const WEEKS = 20;

  /** A plan with an illness and a B-race that starts `shift` days after `MONDAY`, with days from its start. */
  const planFrom = (shift: number) => {
    const base = planInput(WEEKS);
    const start = MONDAY + shift;
    const later = (days: ReadonlyArray<number>) => Arr.map(days, (day) => day + shift);
    const dateOf = (day: number) => formatEpochDayToIsoDate(start + day);
    const weeks: ReadonlyArray<GeneratedWeek> = planOf({
      ...base,
      today: start,
      firstMonday: start,
      raceDay: base.raceDay + shift,
      firstRunDay: start - 400,
      historyFrom: start - 400,
      past: Arr.map(base.past, (week) => ({ ...week, start: week.start + shift })),
      trainedDays: later(base.trainedDays),
      adaptations: [
        { kind: "illness", startDate: dateOf(45), endDate: dateOf(53), capacityPct: 0 },
        { kind: "b_race", startDate: dateOf(76), endDate: dateOf(76), capacityPct: 100 },
      ],
    });
    return Arr.map(weeks, (week) => ({
      ...week,
      start: week.start - start,
      runs: Arr.map(week.runs, (run) => ({
        ...run,
        day: run.day - start,
        slot: Str.replace(`${week.start}:`, "")(run.slot),
      })),
    }));
  };

  it.each([
    ["2027-01-04, after the new year", 14],
    ["2027-10-18, over the end of summer time and the new year", 301],
    ["2028-01-10, over a leap day", 385],
    ["2028-02-28, the week of a leap day", 434],
  ])("change nothing for a start on %s", (name, shift) => {
    expect(name).toContain(formatEpochDayToIsoDate(MONDAY + shift));
    expect(planFrom(shift)).toEqual(planFrom(0));
  });
});

/** The weekdays of a runner with 3 to 6 run days and a long run on Sunday. */
const WEEKDAYS = {
  3: [1, 3, 6],
  4: [1, 3, 4, 6],
  5: [1, 2, 3, 4, 6],
  6: [0, 1, 2, 3, 4, 6],
} as const;

const isHard = (run: GeneratedRun): boolean => isHardTemplate(run.templateId);

/** Plans of 20 weeks for each number of run days, for a low, a middle and a high fitness. */
const PLANS = Arr.flatMap([3, 4, 5, 6] as const, (runDays) =>
  Arr.flatMap([22, 45, 90], (fitness) =>
    Arr.map([10_000, 42_195], (raceDistanceM) => ({
      runDays,
      fitness,
      weeks: planOf(
        planInput(20, {
          raceDistanceM,
          longestRunKm: 24,
          weekEndFitness: [fitness, fitness, fitness, fitness],
          runDays: { weekdays: WEEKDAYS[runDays], longDay: 6 },
        }),
      ),
    })),
  ),
);

/** The largest part of the load of a week in one run. */
const largestShare = (plans: typeof PLANS, matches: (run: GeneratedRun) => boolean): number =>
  Math.max(
    ...Arr.flatMap(plans, ({ weeks }) =>
      Arr.flatMap(weeks, ({ loadBudget, runs }) =>
        Arr.map(Arr.filter(runs, matches), ({ load }) => load / loadBudget),
      ),
    ),
  );

const withRunDays = (matches: (runDays: number) => boolean): typeof PLANS =>
  Arr.filter(PLANS, ({ runDays }) => matches(runDays));

describe("the largest runs of a week", () => {
  it("are a long run of half the load, or of 60 % with 3 run days", () => {
    const most = largestShare(
      withRunDays((runDays) => runDays > 3),
      isLongSlot,
    );
    const mostFewDays = largestShare(
      withRunDays((runDays) => runDays === 3),
      isLongSlot,
    );
    expect(most).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(most).toBeGreaterThan(0.49);
    expect(mostFewDays).toBeLessThanOrEqual(0.6 + 1e-6);
    expect(mostFewDays).toBeGreaterThan(0.58);
  });

  it("have a hard run of 30 % of the load at most", () => {
    const most = largestShare(PLANS, isHard);
    expect(most).toBeLessThanOrEqual(0.3 + 1e-6);
    expect(most).toBeGreaterThan(0.29);
  });

  it("have a hard run of 1.5 times the fitness at most, or of a load of 40", () => {
    const shares = Arr.flatMap(PLANS, ({ fitness, weeks }) => {
      let current = fitness;
      return Arr.flatMap(weeks, ({ runs, start }) => {
        const most = Math.max(40, 1.5 * current);
        const loads = Arr.makeBy(7, (day) =>
          Arr.reduce(runs, 0, (sum, run) => sum + (run.day === start + day ? run.load : 0)),
        );
        current = fitnessAfter(current, loads);
        return Arr.map(Arr.filter(runs, isHard), ({ load }) => load / most);
      });
    });
    expect(Math.max(...shares)).toBeLessThanOrEqual(1 + 1e-6);
    expect(Math.max(...shares)).toBeGreaterThan(0.98);
  });
});

describe("the hard runs of a week", () => {
  const mostHard = (runDays: number, matches: (week: GeneratedWeek) => boolean): number =>
    Math.max(
      ...Arr.flatMap(
        withRunDays((count) => count === runDays),
        ({ weeks }) =>
          Arr.map(Arr.filter(weeks, matches), ({ runs }) => Arr.filter(runs, isHard).length),
      ),
    );

  it("are 1, and 2 from 5 run days in a normal week", () => {
    const isNormal = ({ isDeload, phase }: GeneratedWeek) =>
      !isDeload && phase !== "taper" && phase !== "race";
    expect(Arr.map([3, 4, 5, 6], (runDays) => mostHard(runDays, isNormal))).toEqual([1, 1, 2, 2]);
    expect(mostHard(6, (week) => week.isDeload)).toBe(1);
    expect(mostHard(6, (week) => week.phase === "taper")).toBe(1);
  });
});

describe("the easy runs of a week", () => {
  const minutesOf = (plans: typeof PLANS, isRace = false): ReadonlyArray<number> =>
    Arr.flatMap(plans, ({ weeks }) =>
      Arr.flatMap(weeks, ({ phase, runs }: GeneratedWeek) =>
        (phase === "race") !== isRace
          ? []
          : Arr.flatMap(runs, (run) =>
              run.templateId === "easy" && !isLongSlot(run) ? [run.values["minutes"] ?? 0] : [],
            ),
      ),
    );

  it("take 30 to 75 minutes, 85 with 3 run days, and 30 in the race week", () => {
    const usual = minutesOf(withRunDays((runDays) => runDays > 3));
    const fewDays = minutesOf(withRunDays((runDays) => runDays === 3));
    expect([Math.min(...usual), Math.max(...usual), Math.max(...fewDays)]).toEqual([30, 75, 85]);
    expect(new Set(minutesOf(PLANS, true))).toEqual(new Set([30]));
  });

  it("are not longer than the long run", () => {
    const newRunnerShort = {
      runDays: 3,
      fitness: 0,
      weeks: planOf(
        planInput(3, {
          raceDistanceM: 5000,
          longestRunKm: 0,
          meanWeeklyLoad: null,
          weekEndFitness: [0, 0, 0, 0],
          recentRuns: 0,
          runDays: { weekdays: WEEKDAYS[3], longDay: 6 },
        }),
      ),
    };
    for (const { fitness, runDays, weeks } of [...PLANS, newRunnerShort]) {
      for (const { phase, runs } of weeks) {
        const long = Arr.filter(runs, isLongSlot)[0]?.totals.seconds ?? Number.POSITIVE_INFINITY;
        const easy = Arr.filter(runs, (run) => run.templateId === "easy" && !isLongSlot(run));
        for (const { totals } of easy) {
          expect(
            totals.seconds,
            `${runDays} days, fitness ${fitness}, ${phase}`,
          ).toBeLessThanOrEqual(long);
        }
      }
    }
  });
});

describe("the long run", () => {
  it.each([
    [5000, 14],
    [5001, 18],
    [10_000, 18],
    [10_001, 24],
    [21_097.5, 24],
    [21_101, 32],
    [42_195, 32],
  ])("has a cap for a race of %d m", (raceDistanceM, km) => {
    expect(longRunCapKm(raceDistanceM)).toBe(km);
  });

  it("starts at 8 km for a runner without a history", () => {
    const week = {
      number: 1,
      start: MONDAY,
      phase: "base",
      role: { kind: "normal", weeksToRace: 15 },
      isBRace: false,
      factor: 1,
    } as const;
    const path = startLongRuns(0, 10_000, [week]);
    expect(path.highestKm).toBe(8);
    expect(fullLongRunKm(path, week)).toBe(8);
    expect(longRunTargetKm(8, week, 0)).toBe(8);

    const [first] = planOf(
      planInput(12, {
        raceDistanceM: 10_000,
        longestRunKm: 0,
        meanWeeklyLoad: null,
        weekEndFitness: [0, 0, 0, 0],
        recentRuns: 0,
        runDays: { weekdays: WEEKDAYS[3], longDay: 6 },
      }),
    );
    const [long] = Arr.filter(first?.runs ?? [], isLongSlot);
    expect(long?.templateId).toBe("easy");
    expect(long?.values["minutes"]).toBe(40);
    expect(first?.longRunKm).toBe(7);
  });

  it("takes 3 hours at most", () => {
    const [choice] = longRunChoices(32, 2.2);
    expect(choice).toEqual({ templateId: "long", values: { km: 23 } });
  });

  it("is an easy run on time below 10 km and without a known speed", () => {
    expect(longRunChoices(10, 3)[0]?.templateId).toBe("long");
    expect(longRunChoices(9, 3)).toEqual([{ templateId: "easy", values: { minutes: 50 } }]);
    expect(longRunChoices(32, null)).toEqual([{ templateId: "easy", values: { minutes: 120 } }]);
  });
});
