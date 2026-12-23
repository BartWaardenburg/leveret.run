import { describe, expect, it } from "@effect/vitest";
import { computeFitnessSeries } from "@leveret/models/Fitness";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import { fitnessAfter, hasShortHistory } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { mondayOf, planCalendar, planPhases, usualRunDays } from "../src/generate/Calendar.ts";
import { distanceKmOf, longRunCapKm } from "../src/generate/LongRun.ts";
import { dayMarks, type KeptRun } from "../src/generate/Marks.ts";
import {
  type GeneratedRun,
  type GeneratedWeek,
  type PlanInput,
  raceRefusal,
} from "../src/generate/Plan.ts";
import { validateGenerated } from "../src/generate/Validate.ts";
import {
  isHardTemplate,
  isLongSlot,
  MONDAY,
  planInput,
  planOf,
  randomPlanInput,
} from "./support/generation.ts";

const RANDOM_PLANS = Arr.makeBy(500, (seed) => {
  const input = randomPlanInput(seed);
  return { seed, input, weeks: planOf(input) };
});

const runsOf = (weeks: ReadonlyArray<GeneratedWeek>) => Arr.flatMap(weeks, (week) => week.runs);

const countPhases = (weeks: number, raceDistanceM: number): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const phase of planPhases(weeks, raceDistanceM)) {
    counts[phase] = (counts[phase] ?? 0) + 1;
  }
  return counts;
};

/** The fitness at the end of each week, from the fitness model and not from the plan. */
const weekEndsOf = (input: PlanInput, weeks: ReadonlyArray<GeneratedWeek>) => {
  const [first] = weeks;
  if (first === undefined) {
    return [];
  }
  const zeros = Arr.makeBy(weeks.length * 7, (index) => ({ day: first.start + index, load: 0 }));
  const series = computeFitnessSeries(
    Arr.map(
      Arr.filter(
        [...zeros, ...input.recorded, ...input.kept, ...runsOf(weeks)],
        (run) => run.day < first.start + weeks.length * 7,
      ),
      (run) => ({ date: formatEpochDayToIsoDate(run.day), load: run.load }),
    ),
    { fitness: input.weekEndFitness.at(-1) ?? 0 },
  );
  return Arr.makeBy(weeks.length, (index) => series[index * 7 + 6]?.fitness ?? Number.NaN);
};

const kept = (changes: Partial<KeptRun> & { readonly day: number }): KeptRun => ({
  load: 50,
  isHard: false,
  isLong: false,
  isSkipped: false,
  ...changes,
});

describe("the phases of a plan", () => {
  it.each([
    [1, 10_000, { race: 1 }],
    [2, 10_000, { taper: 1, race: 1 }],
    [3, 10_000, { peak: 1, taper: 1, race: 1 }],
    [4, 10_000, { build: 1, peak: 1, taper: 1, race: 1 }],
    [2, 21_097.5, { taper: 1, race: 1 }],
    [3, 21_097.5, { taper: 2, race: 1 }],
    [4, 21_097.5, { peak: 1, taper: 2, race: 1 }],
    [8, 14_999, { base: 3, build: 2, peak: 1, taper: 1, race: 1 }],
    [8, 15_000, { base: 3, build: 1, peak: 1, taper: 2, race: 1 }],
    [8, 10_000, { base: 3, build: 2, peak: 1, taper: 1, race: 1 }],
    [16, 21_097.5, { base: 7, build: 4, peak: 2, taper: 2, race: 1 }],
    [30, 42_195, { base: 17, build: 8, peak: 2, taper: 2, race: 1 }],
  ])("for %i weeks to a race of %d m", (weeks, distance, expected) => {
    expect(countPhases(weeks, distance)).toEqual(expected);
  });

  it.each([
    [16, 21_097.5, [6, 10]],
    [30, 42_195, [4, 8, 12, 16, 20, 24]],
  ])(
    "counts the deload weeks of %i weeks back from the taper",
    (count, raceDistanceM, expected) => {
      const weeks = planOf(planInput(count, { raceDistanceM }));
      const deloads = Arr.filter(weeks, (week) => week.isDeload);
      expect(Arr.map(deloads, (week) => week.weekNumber)).toEqual(expected);
      for (const week of deloads) {
        const before = weeks[week.weekNumber - 2];
        const share = week.loadBudget / (before?.loadBudget ?? 0);
        expect(share).toBeGreaterThan(0.7);
        expect(share).toBeLessThanOrEqual(0.8);
      }
    },
  );

  it("have at most 3 loading weeks in a row, and up to 5 at the start", () => {
    for (const distance of [10_000, 42_195]) {
      for (const count of Arr.range(1, 52)) {
        const weeks = planCalendar(MONDAY, MONDAY + count * 7 - 1, distance);
        const loading = Arr.takeWhile(weeks, ({ phase }) => phase !== "taper" && phase !== "race");
        const deloads = Arr.filter(
          [...loading.keys()],
          (index) => loading[index]?.role.kind === "deload",
        );
        const [first = loading.length, ...later] = deloads;
        expect(first, `${count} weeks`).toBeGreaterThanOrEqual(Math.min(2, loading.length));
        expect(first, `${count} weeks`).toBeLessThanOrEqual(5);
        for (const [index, deload] of [...later, loading.length].entries()) {
          expect(deload - (deloads[index] ?? deload), `${count} weeks`).toBeLessThanOrEqual(4);
        }
      }
    }
  });

  it("stay the same when the plan is built again in a later week", () => {
    const shapeOf = (weeks: ReadonlyArray<GeneratedWeek>) =>
      Arr.map(weeks, ({ isDeload, phase, start, weekNumber }) => ({
        isDeload,
        phase,
        start,
        weekNumber,
      }));
    const first = shapeOf(planOf(planInput(16)));
    for (const later of Arr.range(1, 15)) {
      const again = planOf(planInput(16, { today: MONDAY + later * 7 + 2 }));
      expect(shapeOf(again)).toEqual(first.slice(later));
    }
  });
});

describe("500 random plans", () => {
  it("raise fitness by at most 5 points in a week and 18 points in 4 weeks", () => {
    for (const { input, seed, weeks } of RANDOM_PLANS) {
      const ends = [...input.weekEndFitness, ...weekEndsOf(input, weeks)];
      for (const [index, week] of weeks.entries()) {
        const end = ends[index + 4] ?? Number.NaN;
        expect(week.fitnessRise, `seed ${seed}`).toBeCloseTo(end - (ends[index + 3] ?? 0), 6);
        // The runs of the runner alone can break a limit. The plan then adds none.
        // In a short history the rise comes from the start of fitness at 0.
        if (week.runs.length > 0 && !hasShortHistory(input.firstRunDay, week.start)) {
          expect(end - (ends[index + 3] ?? 0), `seed ${seed}`).toBeLessThanOrEqual(5 + 1e-9);
          expect(end - (ends[index] ?? 0), `seed ${seed}`).toBeLessThanOrEqual(18 + 1e-9);
        }
      }
    }
  });

  it("raise the mean load of a short history by at most 6 % in a week", () => {
    const short = Arr.filter(RANDOM_PLANS, ({ input }) =>
      hasShortHistory(input.firstRunDay, mondayOf(input.today)),
    );
    expect(short.length).toBeGreaterThan(50);
    for (const { input, seed, weeks } of short) {
      let most = Math.max(80, input.meanWeeklyLoad ?? 0);
      for (const week of weeks) {
        expect(week.loadBudget, `seed ${seed}`).toBeLessThanOrEqual(most + 1e-6);
        // Only a normal week raises the load of the next one.
        if (!week.isDeload && week.phase !== "taper" && week.phase !== "race") {
          most *= 1.06;
        }
      }
    }
  });

  it("have no generated run above the budget of its week", () => {
    for (const { input, seed, weeks } of RANDOM_PLANS) {
      for (const week of Arr.filter(weeks, (candidate) => candidate.runs.length > 0)) {
        const load = Arr.reduce(
          Arr.filter(
            [...input.recorded, ...input.kept, ...week.runs],
            (run) => run.day >= week.start && run.day < week.start + 7,
          ),
          0,
          (sum, run) => sum + run.load,
        );
        expect(load, `seed ${seed}`).toBeLessThanOrEqual(week.loadBudget + 1e-6);
      }
    }
  });

  it.effect("have only workouts that pass each check", () =>
    Effect.gen(function* () {
      for (const { input, weeks } of RANDOM_PLANS) {
        // The same values give the same workout, so the smallest budget covers each copy.
        const budgets = new Map<string, readonly [GeneratedRun, number]>();
        for (const { loadBudget, runs } of weeks) {
          for (const run of runs) {
            const key = `${run.templateId} ${Arr.join(Arr.map(Rec.values(run.values), String), " ")}`;
            const [, other = loadBudget] = budgets.get(key) ?? [];
            budgets.set(key, [run, Math.min(other, loadBudget)]);
          }
        }
        for (const [run, maxLoad] of budgets.values()) {
          yield* validateGenerated(run.workout, { ...input.runner, maxLoad });
        }
      }
    }),
  );

  it("keep hard and long runs apart, and off the days before the race", () => {
    for (const { input, seed, weeks } of RANDOM_PLANS) {
      const runs = runsOf(weeks);
      const hard = Arr.filter(runs, (run) => isHardTemplate(run.templateId));
      const long = Arr.filter(runs, isLongSlot);
      const others = [...input.recorded, ...Arr.filter(input.kept, (run) => !run.isSkipped)];
      const hardDays = Arr.map(
        [...hard, ...Arr.filter(others, (run) => run.isHard)],
        (run) => run.day,
      );
      const longDays = Arr.map(
        [...long, ...Arr.filter(others, (run) => run.isLong)],
        (run) => run.day,
      );
      for (const run of hard) {
        const near = Arr.filter(hardDays, (day) => day !== run.day && Math.abs(day - run.day) < 3);
        expect(near, `seed ${seed}`).toEqual([]);
        expect(Arr.filter(longDays, (day) => Math.abs(day - run.day) < 2)).toEqual([]);
        expect(input.raceDay - run.day).toBeGreaterThanOrEqual(4);
      }
      for (const run of long) {
        const near = Arr.filter(longDays, (day) => day !== run.day && Math.abs(day - run.day) < 5);
        expect(near, `seed ${seed}`).toEqual([]);
        expect(input.raceDay - run.day).toBeGreaterThanOrEqual(6);
      }
      expect(Arr.every(runs, (run) => run.day >= input.today && run.day < input.raceDay - 2)).toBe(
        true,
      );
    }
  });

  it("give one run a day at most, and none on a day with a run of the runner", () => {
    for (const { input, seed, weeks } of RANDOM_PLANS) {
      const days = Arr.map(runsOf(weeks), (run) => run.day);
      expect(new Set(days).size, `seed ${seed}`).toBe(days.length);
      const taken = new Set(Arr.map([...input.recorded, ...input.kept], (run) => run.day));
      expect(Arr.filter(days, (day) => taken.has(day))).toEqual([]);
      expect(new Set(Arr.map(runsOf(weeks), (run) => run.slot)).size).toBe(days.length);
    }
  });

  it("are the same for the same input", () => {
    for (const { input, weeks } of RANDOM_PLANS.slice(0, 50)) {
      expect(planOf(input)).toEqual(weeks);
    }
  });
});

describe("the long run", () => {
  it.each([10_000, 21_097.5, 42_195])("rises by 2 km at most to the cap of %d m", (distance) => {
    const weeks = planOf(
      planInput(24, {
        raceDistanceM: distance,
        weekEndFitness: [70, 70, 70, 70],
        runner: { cpWatts: 270, wPrimeJoules: 18_000, speedMps: 3.3 },
      }),
    );
    const normal = Arr.map(
      Arr.filter(
        weeks,
        (week) => !week.isDeload && week.phase !== "taper" && week.phase !== "race",
      ),
      (week) => week.longRunKm,
    );
    for (const [index, km] of normal.entries()) {
      expect(km - (normal[index - 1] ?? km)).toBeLessThanOrEqual(2);
    }
    expect(Math.max(...normal)).toBe(longRunCapKm(distance));
    expect(weeks.at(-1)?.longRunKm).toBe(0);
  });

  const fullWeeksOf = (weeks: ReadonlyArray<GeneratedWeek>): ReadonlyArray<number> =>
    Arr.map(
      Arr.filter(
        weeks,
        ({ isDeload, phase }) => !isDeload && phase !== "taper" && phase !== "race",
      ),
      (week) => week.longRunKm,
    );

  it("spreads its rise over the full weeks, with the cap in the last one", () => {
    expect(fullWeeksOf(planOf(planInput(16)))).toEqual([
      15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 24,
    ]);
  });

  it("starts at 75 % of the cap for a runner who already runs longer", () => {
    const full = fullWeeksOf(planOf(planInput(16, { longestRunKm: 24 })));
    expect(full[0]).toBe(19);
    expect(full.at(-1)).toBe(24);
  });

  it("takes 75 % of the last full week in a deload week", () => {
    const weeks = planOf(planInput(16));
    expect([weeks[4]?.longRunKm, weeks[5]?.longRunKm]).toEqual([19, 14]);
  });

  it("goes back to the full length after an illness, 2 km a week at most", () => {
    const illness = {
      kind: "illness" as const,
      startDate: formatEpochDayToIsoDate(MONDAY + 7),
      endDate: formatEpochDayToIsoDate(MONDAY + 20),
      capacityPct: 0,
    };
    const full = fullWeeksOf(planOf(planInput(16, { adaptations: [illness], longestRunKm: 10 })));
    expect(full.at(-1)).toBe(22);
    expect(full.slice(1, 3)).toEqual([0, 0]);
    for (const [index, km] of full.slice(6).entries()) {
      expect(km - (full[index + 5] ?? km)).toBeLessThanOrEqual(2);
    }
  });

  it("is at 60 and 40 % of the longest in the taper", () => {
    const weeks = planOf(planInput(16));
    const taper = Arr.map(
      Arr.filter(weeks, (week) => week.phase === "taper"),
      (week) => week.longRunKm,
    );
    expect(taper).toEqual([14, 9]);
  });

  it("keeps the cap of the race in the last 14 days, also for a runner who runs longer", () => {
    // The race is on a Wednesday, so the last full week ends 10 days before it.
    const weeks = planOf(
      planInput(6, { raceDistanceM: 5000, longestRunKm: 30, raceDay: MONDAY + 37 }),
    );
    const late = Arr.filter(
      Arr.flatMap(weeks, (week) => week.runs),
      (run) => isLongSlot(run) && run.day > MONDAY + 23,
    );
    expect(late.length).toBeGreaterThan(0);
    for (const { totals } of late) {
      expect(distanceKmOf(totals)).toBeLessThanOrEqual(14 * 0.6);
    }
  });

  it("does not come back after the runner skipped it", () => {
    const skipped = kept({ day: MONDAY + 6, load: 0, isLong: true, isSkipped: true });
    const [week] = planOf(planInput(16, { kept: [skipped] }));
    expect(Arr.some(week?.runs ?? [], isLongSlot)).toBe(false);
  });
});

describe("the marks of an adaptation", () => {
  it("cover only the days that the rules look at", () => {
    const endless = {
      kind: "vacation",
      startDate: "0001-01-01",
      endDate: "9999-12-31",
      capacityPct: 0,
    } as const;
    const { closed, easyOnly } = dayMarks([], [], [endless], { first: MONDAY, last: MONDAY + 9 });
    expect([closed.size, easyOnly.size]).toEqual([10, 10]);
  });
});

describe("a run that the runner moved to the next week", () => {
  it("keeps its place in the week of its slot", () => {
    const moved = kept({ day: MONDAY + 7, load: 60, isLong: true, slot: `${MONDAY}:long` });
    const [week] = planOf(planInput(16, { kept: [moved] }));
    expect(Arr.some(week?.runs ?? [], isLongSlot)).toBe(false);
  });
});

describe("a run that the runner did or moved in the week before its slot", () => {
  it.each(["long", "q1"])("keeps the place of %s in the week of its slot", (name) => {
    const slot = `${MONDAY}:${name}`;
    const isPurpose = ({ slot: made }: { readonly slot: string }): boolean =>
      Str.startsWith(`${MONDAY}:${Str.slice(0, 1)(name)}`)(made);
    const over = kept({
      day: MONDAY - 1,
      load: 0,
      isLong: name === "long",
      isHard: name === "q1",
      isOver: true,
      slot,
    });
    const countOf = (input: PlanInput): number =>
      Arr.filter(planOf(input)[0]?.runs ?? [], isPurpose).length;
    // Three run days give one hard run in a week.
    const runDays = { weekdays: [1, 3, 6], longDay: 6 };
    expect(countOf(planInput(16, { runDays }))).toBe(1);
    expect(countOf(planInput(16, { runDays, kept: [over] }))).toBe(0);
  });
});

describe("a plan for a runner without a base", () => {
  it("starts a new runner with easy runs and a small load", () => {
    const weeks = planOf(
      planInput(12, {
        weekEndFitness: [0, 0, 0, 0],
        meanWeeklyLoad: null,
        longestRunKm: 0,
        recentRuns: 0,
        raceDistanceM: 5000,
        runner: { cpWatts: 200, wPrimeJoules: null, speedMps: null },
        runDays: { weekdays: [1, 3, 6], longDay: 6 },
      }),
    );
    expect(weeks[0]?.loadBudget).toBeLessThanOrEqual(90);
    expect(Arr.every(runsOf(weeks), (run) => run.templateId === "easy")).toBe(true);
    expect(runsOf(weeks).length).toBeGreaterThan(20);
  });

  it("gives no hard run in the first 3 weeks after 4 weeks without a run", () => {
    const weeks = planOf(
      planInput(16, {
        weekEndFitness: [55, 46, 39, 33],
        meanWeeklyLoad: 0,
        longestRunKm: 0,
        recentRuns: 0,
      }),
    );
    const early = runsOf(weeks.slice(0, 3));
    expect(Arr.some(early, (run) => isHardTemplate(run.templateId))).toBe(false);
    expect(weeks[0]?.loadBudget).toBeLessThan(100);
  });
});

describe("a plan for a runner with a short history", () => {
  /** A runner with a constant load since `days` days before the first week. */
  const newcomer = (days: number, weekly: number): Partial<PlanInput> => ({
    firstRunDay: MONDAY - days,
    meanWeeklyLoad: weekly,
    weekEndFitness: Arr.map([21, 14, 7, 0], (before) =>
      fitnessAfter(
        0,
        Arr.map(Arr.range(1, Math.max(1, days - before)), () => (days > before ? weekly / 7 : 0)),
      ),
    ),
    runDays: { weekdays: [1, 3, 5, 6], longDay: 6 },
  });

  it("starts near the mean load of 3 weeks, on the usual run days", () => {
    const [first, second] = planOf(planInput(12, newcomer(21, 300)));
    expect(first?.loadBudget).toBeGreaterThan(270);
    expect(first?.loadBudget).toBeLessThanOrEqual(300);
    expect(new Set(Arr.map(first?.runs ?? [], (run) => run.day - MONDAY))).toEqual(
      new Set([1, 3, 5, 6]),
    );
    expect(second?.runs).toHaveLength(4);
  });

  it("gives no hard run before 28 days of history", () => {
    const weeks = planOf(planInput(12, newcomer(14, 400)));
    const hasHard = Arr.map(weeks.slice(0, 3), (week) =>
      Arr.some(week.runs, (run) => isHardTemplate(run.templateId)),
    );
    expect(hasHard).toEqual([false, false, true]);
  });

  it("gets the limits of fitness from day 70 on", () => {
    const fast = { ...newcomer(28, 700), weekEndFitness: [0, 15, 28, 40] };
    const loadAt = (days: number): number =>
      planOf(planInput(12, { ...fast, firstRunDay: MONDAY - days }))[0]?.loadBudget ?? 0;
    expect(loadAt(69)).toBeGreaterThan(200);
    expect(loadAt(70)).toBe(0);
  });
});

describe("a race that is near, far or in the past", () => {
  it("gives only short easy runs for a race in 5 days", () => {
    const [week, ...others] = planOf(planInput(1, { raceDay: MONDAY + 5 }));
    expect(others).toEqual([]);
    expect(week?.phase).toBe("race");
    expect(Arr.map(week?.runs ?? [], (run) => [run.templateId, run.values["minutes"]])).toEqual([
      ["easy", 30],
      ["easy", 30],
    ]);
  });

  it("holds the load until 24 weeks before a race in 40 weeks", () => {
    const weeks = planOf(planInput(40, { raceDistanceM: 42_195 }));
    expect(weeks).toHaveLength(40);
    const held = Arr.filter(weeks.slice(0, 16), (week) => !week.isDeload);
    const budgets = Arr.map(held, (week) => week.loadBudget);
    expect(Math.max(...budgets)).toBeLessThanOrEqual(45 * 7);
  });

  it("refuses a race in the past and a race above 52 weeks", () => {
    expect(raceRefusal(MONDAY, MONDAY, MONDAY - 1)).toBe("race-in-past");
    expect(raceRefusal(MONDAY, MONDAY, MONDAY + 52 * 7)).toBe("race-too-far");
    expect(raceRefusal(MONDAY, MONDAY, MONDAY + 52 * 7 - 1)).toBeNull();
    expect(raceRefusal(MONDAY, MONDAY, MONDAY)).toBeNull();
  });
});

describe("a week without room for a run", () => {
  /** A runner with a jump in fitness, so the limit over 4 weeks leaves the first week no room. */
  const jumped = planInput(16, { weekEndFitness: [20, 26, 32, 45], meanWeeklyLoad: 300 });

  it("does not lower the weeks after it", () => {
    const [first, ...later] = planOf(jumped);
    expect(first?.loadBudget).toBeLessThan(150);
    expect(Math.max(...Arr.map(later, (week) => week.loadBudget))).toBeGreaterThan(300);
  });

  it("does not lower the long run after it", () => {
    const long = Arr.map(planOf(jumped), (week) => week.longRunKm);
    expect(Math.max(...long)).toBe(24);
  });

  it("keeps both limits of fitness in each week", () => {
    const weeks = planOf(jumped);
    const ends = [...jumped.weekEndFitness, ...weekEndsOf(jumped, weeks)];
    for (const [index, week] of weeks.entries()) {
      if (week.runs.length > 0) {
        const end = ends[index + 4] ?? 0;
        expect(end - (ends[index + 3] ?? 0)).toBeLessThanOrEqual(5 + 1e-9);
        expect(end - (ends[index] ?? 0)).toBeLessThanOrEqual(18 + 1e-9);
      }
    }
  });
});

describe("the runs of a week", () => {
  it("tries the next hard template when the first one has too much load", () => {
    const weeks = planOf(
      planInput(8, {
        weekEndFitness: [25, 25, 25, 25],
        raceDistanceM: 10_000,
        longestRunKm: 8,
        runDays: { weekdays: [1, 3, 6], longDay: 6 },
      }),
    );
    const build = Arr.filter(weeks, (week) => week.phase === "build" && !week.isDeload);
    expect(build.length).toBeGreaterThan(0);
    for (const week of build) {
      expect(Arr.filter(week.runs, (run) => isHardTemplate(run.templateId))).toHaveLength(1);
    }
  });

  it("gives a started week the load of the run days that are left", () => {
    const [started] = planOf(planInput(16, { today: MONDAY + 5 }));
    const loadOf = (week: GeneratedWeek | undefined): number =>
      Arr.reduce(week?.runs ?? [], 0, (sum, run) => sum + run.load);
    expect(loadOf(started)).toBeLessThanOrEqual((45 * 7 * 1.06 * 2) / 5);
    expect(loadOf(started)).toBeGreaterThan(80);
    expect(Arr.every(started?.runs ?? [], (run) => run.day >= MONDAY + 5)).toBe(true);
  });

  it("puts no run in an illness without capacity, and starts lower after it", () => {
    const illness = {
      kind: "illness" as const,
      startDate: formatEpochDayToIsoDate(MONDAY + 7),
      endDate: formatEpochDayToIsoDate(MONDAY + 13),
      capacityPct: 0,
    };
    const plain = planOf(planInput(16));
    const weeks = planOf(planInput(16, { adaptations: [illness] }));
    expect(weeks[1]?.runs).toEqual([]);
    expect(weeks[2]?.loadBudget).toBeLessThan((plain[2]?.loadBudget ?? 0) * 0.75);
  });

  it.each([0, 30, 60, 100])("puts no run in a vacation with a capacity of %i", (capacityPct) => {
    const vacation = (first: number, last: number) => ({
      kind: "vacation" as const,
      startDate: formatEpochDayToIsoDate(MONDAY + first),
      endDate: formatEpochDayToIsoDate(MONDAY + last),
      capacityPct,
    });
    const whole = planOf(planInput(16, { adaptations: [vacation(7, 13)] }));
    expect(whole[1]?.runs).toEqual([]);
    expect(whole[2]?.runs.length).toBeGreaterThan(0);
    // From a Friday on, the days before it do not get the load of the vacation.
    const part = planOf(planInput(16, { adaptations: [vacation(11, 13)] }))[1]?.runs ?? [];
    const none =
      planOf(planInput(16, { adaptations: [{ ...vacation(11, 13), capacityPct: 0 }] }))[1]?.runs ??
      [];
    const loadOf = (runs: ReadonlyArray<GeneratedRun>): number =>
      Arr.reduce(runs, 0, (total, { load }) => total + load);
    expect(part.length).toBeGreaterThan(0);
    expect(Arr.every(part, ({ day }) => day < MONDAY + 11)).toBe(true);
    expect(loadOf(none)).toBeGreaterThan(0);
    expect(Math.abs(loadOf(part) - loadOf(none))).toBeLessThan(loadOf(none) * 0.1);
  });

  it("counts the runs inside a vacation as a part of the share of the vacation", () => {
    const vacation = {
      kind: "vacation" as const,
      startDate: formatEpochDayToIsoDate(MONDAY + 7),
      endDate: formatEpochDayToIsoDate(MONDAY + 9),
      capacityPct: 100,
    };
    const runsAfter = (load: number, day = 7): ReadonlyArray<GeneratedRun> =>
      planOf(
        planInput(16, {
          today: MONDAY + 10,
          adaptations: [vacation],
          recorded: Arr.map(load === 0 ? [] : [day, day + 1], (each) => ({
            day: MONDAY + each,
            load,
            isHard: false,
            isLong: false,
          })),
        }),
      )[0]?.runs ?? [];
    const loadOf = (runs: ReadonlyArray<GeneratedRun>): number =>
      Arr.reduce(runs, 0, (total, { load }) => total + load);
    const hardRuns = (runs: ReadonlyArray<GeneratedRun>): number =>
      Arr.filter(runs, ({ slot }) => Str.includes(":q")(slot)).length;
    const none = runsAfter(0);
    const easy = runsAfter(40);
    expect(hardRuns(none)).toBe(1);
    expect(hardRuns(easy)).toBe(1);
    expect(Math.abs(loadOf(easy) - loadOf(none))).toBeLessThan(loadOf(none) * 0.1);
    // The load above the share of the vacation still comes off the days after it.
    expect(loadOf(runsAfter(120))).toBeLessThan(loadOf(easy));
  });

  it("removes the stored runs of a vacation that comes later", () => {
    const plain = planOf(planInput(16))[1]?.runs ?? [];
    const open = Arr.map(plain, ({ day, slot, templateId, values }) => ({
      day,
      slot,
      templateId,
      values,
    }));
    const vacation = {
      kind: "vacation" as const,
      startDate: formatEpochDayToIsoDate(MONDAY + 7),
      endDate: formatEpochDayToIsoDate(MONDAY + 13),
      capacityPct: 30,
    };
    expect(planOf(planInput(16, { open, adaptations: [vacation] }))[1]?.runs).toEqual([]);
  });

  it("keeps the day of a B-race free and has no hard run in the 2 days before it", () => {
    const day = MONDAY + 7 + 5;
    const race = {
      kind: "b_race" as const,
      startDate: formatEpochDayToIsoDate(day),
      endDate: formatEpochDayToIsoDate(day),
      capacityPct: 100,
    };
    const weeks = planOf(planInput(16, { adaptations: [race] }));
    const near = Arr.filter(runsOf(weeks), (run) => run.day >= day - 2 && run.day <= day);
    expect(weeks[1]?.isBRace).toBe(true);
    expect(Arr.some(near, (run) => run.day === day)).toBe(false);
    expect(Arr.every(near, (run) => run.templateId === "easy")).toBe(true);
  });

  it("raises a hard run after a run inside its targets and lowers it after a miss", () => {
    const first = (inTargetShare: number): number | undefined => {
      const history = [
        { templateId: "tempo", values: { minutes: 25 }, day: MONDAY - 6, inTargetShare },
        { templateId: "steady-reps", values: { count: 2 }, day: MONDAY - 3, inTargetShare: null },
      ];
      const [tempo] = Arr.filter(
        runsOf(planOf(planInput(16, { history }))),
        (run) => run.templateId === "tempo",
      );
      return tempo?.values["minutes"];
    };
    expect(first(0.95)).toBe(30);
    expect(first(0.8)).toBe(25);
    expect(first(0.5)).toBe(20);
  });
});

describe("the usual run days", () => {
  const weeksOfDays = (weekdays: ReadonlyArray<number>): ReadonlyArray<number> =>
    Arr.flatMap(Arr.range(1, 8), (back) => Arr.map(weekdays, (day) => MONDAY - back * 7 + day));

  it("are the most frequent weekdays and the day of the long runs", () => {
    const days = [...weeksOfDays([0, 2, 4, 5]), MONDAY - 6];
    expect(usualRunDays(days, weeksOfDays([5]), MONDAY)).toEqual({
      weekdays: [0, 2, 4, 5],
      longDay: 5,
    });
  });

  it("count only the full weeks of a short history", () => {
    const days = Arr.flatMap([1, 2, 3], (back) =>
      Arr.map([0, 2, 4, 5], (day) => MONDAY - back * 7 + day),
    );
    expect(usualRunDays(days, [MONDAY - 2], MONDAY, 3).weekdays).toEqual([0, 2, 4, 5]);
  });

  it("are Tuesday, Thursday and Sunday without a history", () => {
    expect(usualRunDays([], [], MONDAY)).toEqual({ weekdays: [1, 3, 6], longDay: 6 });
  });
});
