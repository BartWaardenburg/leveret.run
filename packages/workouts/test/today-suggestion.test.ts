import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { KeptRun, RecordedRun } from "../src/generate/Marks.ts";
import { suggestToday, type TodayInput, type TodaySuggestion } from "../src/generate/Today.ts";
import { diceOf, isHardTemplate, MONDAY } from "./support/generation.ts";

const WEDNESDAY = MONDAY + 2;
const SATURDAY = MONDAY + 5;

const today = (changes: Partial<TodayInput> = {}): TodayInput => ({
  day: WEDNESDAY,
  runner: { cpWatts: 270, wPrimeJoules: 18_000, speedMps: 3 },
  speedMps: 3,
  fitness: 50,
  form: 0,
  firstRunDay: MONDAY - 400,
  weekStartFitness: 50,
  fourWeeksBeforeFitness: 50,
  weekBudget: 350,
  phase: null,
  race: null,
  planLongKm: 0,
  longestRunKm: 14,
  recentRuns: 16,
  trainedDays: Arr.makeBy(28, (back) => WEDNESDAY - 2 * back - 1),
  recorded: [],
  scheduled: [],
  history: [],
  adaptations: [],
  ...changes,
});

const suggest = (changes: Partial<TodayInput> = {}): TodaySuggestion =>
  Effect.runSync(suggestToday(today(changes)));

const idsOf = ({ candidates }: TodaySuggestion): ReadonlyArray<string> =>
  Arr.map(candidates, (candidate) => candidate.templateId);

const run = (day: number, changes: Partial<RecordedRun> = {}): RecordedRun => ({
  day,
  load: 50,
  isHard: false,
  isLong: false,
  ...changes,
});

const scheduled = (day: number, changes: Partial<KeptRun> = {}): KeptRun => ({
  ...run(day),
  isSkipped: false,
  ...changes,
});

describe("a workout for today", () => {
  it("T0: gives nothing on a day with a planned or a recorded run", () => {
    expect(idsOf(suggest({ scheduled: [scheduled(WEDNESDAY)] }))).toEqual([]);
    expect(idsOf(suggest({ recorded: [run(WEDNESDAY)] }))).toEqual([]);
    const skipped = scheduled(WEDNESDAY, { isSkipped: true, load: 0 });
    expect(idsOf(suggest({ scheduled: [skipped] }))).not.toEqual([]);
  });

  it("T1: gives the easy defaults without a critical power", () => {
    const { candidates } = suggest({ runner: null });
    expect(
      Arr.map(candidates, ({ rule, templateId, values }) => [rule, templateId, values]),
    ).toEqual([
      ["T1", "easy", {}],
      ["T1", "recovery", {}],
    ]);
    expect(candidates[0]?.totals).toEqual({ seconds: 2700, distanceM: 8100 });
  });

  it("T3: gives no hard run in the 7 days after an illness of 7 days", () => {
    const hardAfter = (kind: "illness" | "vacation", days: number, daysBack: number): number => {
      const last = WEDNESDAY - daysBack - 1;
      const { candidates } = suggest({
        trainedDays: Arr.filter(
          Arr.makeBy(60, (back) => WEDNESDAY - back - 1),
          (day) => day <= last - days || day > last,
        ),
        adaptations: [
          {
            kind,
            startDate: formatEpochDayToIsoDate(last - days + 1),
            endDate: formatEpochDayToIsoDate(last),
            capacityPct: 0,
          },
        ],
      });
      return Arr.filter(candidates, ({ rule }) => rule === "T5").length;
    };
    expect(hardAfter("illness", 7, 1)).toBe(0);
    expect(hardAfter("illness", 10, 6)).toBe(0);
    expect(hardAfter("illness", 10, 7)).toBe(1);
    expect(hardAfter("illness", 6, 1)).toBe(1);
    expect(hardAfter("vacation", 10, 1)).toBe(1);
  });

  it("T2: gives recovery after a hard run, after a long run and with a low form", () => {
    const expected = ["recovery", "easy"];
    expect(idsOf(suggest({ recorded: [run(WEDNESDAY - 1, { isHard: true })] }))).toEqual(expected);
    expect(idsOf(suggest({ recorded: [run(WEDNESDAY - 1, { isLong: true })] }))).toEqual(expected);
    expect(idsOf(suggest({ form: -25.1 }))).toEqual(expected);
    expect(idsOf(suggest({ form: -25 }))).not.toEqual(expected);
  });

  it("T3: gives no hard run after two in 7 days or one in the last 2 days", () => {
    const hard = (back: number): RecordedRun => run(WEDNESDAY - back, { isHard: true });
    expect(idsOf(suggest({ recorded: [hard(2)] }))).toEqual(["easy"]);
    expect(idsOf(suggest({ recorded: [hard(4), hard(7)] }))).toEqual(["easy"]);
    expect(idsOf(suggest({ recorded: [hard(4), hard(8)] }))).toEqual(["tempo", "easy"]);
  });

  it("gives no hard run near a planned hard or long run", () => {
    const hardFriday = scheduled(WEDNESDAY + 2, { isHard: true });
    const longThursday = scheduled(WEDNESDAY + 1, { isLong: true });
    expect(idsOf(suggest({ scheduled: [hardFriday] }))).toEqual(["easy"]);
    expect(idsOf(suggest({ scheduled: [longThursday] }))).toEqual(["easy"]);
  });

  it("gives no hard run without a base", () => {
    expect(idsOf(suggest({ recentRuns: 5 }))).toEqual(["easy"]);
    expect(idsOf(suggest({ fitness: 19 }))).toEqual(["easy"]);
  });

  it("reads a short history without its start at 0", () => {
    const short = {
      firstRunDay: WEDNESDAY - 30,
      fitness: 22,
      form: -26,
      weekStartFitness: 20,
      fourWeeksBeforeFitness: 0,
      weekBudget: 300,
    };
    expect(suggest(short).loadLeft).toBe(300);
    expect(idsOf(suggest(short))).toEqual(["tempo", "easy"]);
    expect(idsOf(suggest({ ...short, firstRunDay: WEDNESDAY - 27 }))).toEqual(["easy"]);
    expect(suggest({ ...short, firstRunDay: null }).loadLeft).toBeLessThan(300);
    expect(idsOf(suggest({ ...short, firstRunDay: null }))[0]).toBe("recovery");
  });

  it("T4: puts the long run first on a weekend day", () => {
    const runner = { fitness: 80, weekBudget: 600 };
    const first = suggest({ ...runner, day: SATURDAY }).candidates[0];
    expect([first?.rule, first?.templateId, first?.values]).toEqual(["T4", "long", { km: 16 }]);
    const planned = suggest({ ...runner, day: SATURDAY, planLongKm: 12 }).candidates[0];
    expect(planned?.values).toEqual({ km: 12 });
    expect(idsOf(suggest(runner))).not.toContain("long");
    const long = run(SATURDAY - 6, { isLong: true });
    expect(idsOf(suggest({ ...runner, day: SATURDAY, recorded: [long] }))).not.toContain("long");
    const sunday = scheduled(SATURDAY + 1, { isLong: true });
    expect(idsOf(suggest({ ...runner, day: SATURDAY, scheduled: [sunday] }))).not.toContain("long");
  });

  it("T4: gives a shorter long run in the last 13 days before the race", () => {
    const kmAt = (
      daysToRace: number,
      {
        distanceM = 21_097.5,
        longestRunKm = 20,
        planLongKm = 0,
      }: {
        readonly distanceM?: number;
        readonly longestRunKm?: number;
        readonly planLongKm?: number;
      } = {},
    ): number | undefined => {
      const { candidates } = suggest({
        fitness: 80,
        weekBudget: 600,
        day: SATURDAY,
        race: { day: SATURDAY + daysToRace, distanceM },
        longestRunKm,
        planLongKm,
      });
      return Arr.findFirst(candidates, ({ rule }) => rule === "T4").pipe(
        Option.map(({ values }) => values["km"]),
        Option.getOrUndefined,
      );
    };
    expect([kmAt(14), kmAt(13), kmAt(8)]).toEqual([22, 12, 12]);
    expect([
      kmAt(14, { planLongKm: 18 }),
      kmAt(13, { planLongKm: 18 }),
      kmAt(13, { planLongKm: 11 }),
    ]).toEqual([18, 12, 11]);
    expect(kmAt(10, { distanceM: 5000, longestRunKm: 30 })).toBeUndefined();
    expect(kmAt(10, { distanceM: 10_000, longestRunKm: 30 })).toBe(10);
  });

  it("T4: keeps the distance to a long run of the next and the last week", () => {
    const sunday = MONDAY + 6;
    const runner = { fitness: 80, weekBudget: 600, day: sunday };
    const planned = (after: number) =>
      idsOf(suggest({ ...runner, scheduled: [scheduled(sunday + after, { isLong: true })] }));
    expect(planned(1)).not.toContain("long");
    expect(planned(4)).not.toContain("long");
    expect(planned(5)).toContain("long");
    const done = (before: number) =>
      idsOf(suggest({ ...runner, recorded: [run(sunday - before, { isLong: true })] }));
    expect(done(6)).not.toContain("long");
    expect(done(7)).toContain("long");
  });

  it("T3: keeps the distance to a hard and a long run of the next week", () => {
    const sunday = MONDAY + 6;
    const withRun = (after: number, changes: Partial<KeptRun>) =>
      idsOf(suggest({ day: sunday, scheduled: [scheduled(sunday + after, changes)] }));
    expect(withRun(2, { isHard: true })).not.toContain("tempo");
    expect(withRun(3, { isHard: true })).toContain("tempo");
    expect(withRun(1, { isLong: true })).not.toContain("tempo");
    expect(withRun(2, { isLong: true })).toContain("tempo");
  });

  it("T0: gives a workout on a day with a planned run that the runner did before", () => {
    const over = scheduled(WEDNESDAY, { isOver: true, load: 0, isHard: true });
    expect(idsOf(suggest({ scheduled: [over] }))).toContain("tempo");
  });

  it("T5: takes the hard template of the phase that is the longest ago", () => {
    const tempo = { templateId: "tempo", values: {}, day: WEDNESDAY - 9, inTargetShare: null };
    expect(idsOf(suggest())).toEqual(["tempo", "easy"]);
    expect(idsOf(suggest({ history: [tempo] }))).toEqual(["steady-reps", "easy"]);
    expect(idsOf(suggest({ phase: "build" }))).toEqual(["reps-threshold", "easy"]);
    expect(idsOf(suggest({ phase: "peak" }))).toEqual(["reps-vo2", "easy"]);
    expect(suggest({ phase: "taper" }).candidates[0]?.values).toEqual({ count: 2, workMinutes: 4 });
  });

  it("T6: fits the easy run into the load that is left", () => {
    const easy = (weekBudget: number): number | undefined =>
      suggest({ weekBudget, fitness: 19 }).candidates[0]?.values["minutes"];
    expect(easy(350)).toBe(45);
    expect(easy(30)).toBe(30);
    expect(easy(20)).toBeUndefined();
  });

  it("T7: moves the values by the time in target of the last run", () => {
    const next = (inTargetShare: number | null, back = 9): number | undefined =>
      suggest({
        fitness: 70,
        phase: "taper",
        history: [
          {
            templateId: "reps-threshold",
            values: { count: 8 },
            day: WEDNESDAY - back,
            inTargetShare,
          },
        ],
      }).candidates[0]?.values["count"];
    expect([next(0.9), next(0.8), next(null), next(0.69)]).toEqual([4, 4, 4, 3]);
    expect(next(0.9, 29)).toBe(2);
  });

  it("gives only a short easy run in the race week and nothing on the last 2 days", () => {
    const at = (days: number) =>
      suggest({ phase: "race", race: { day: WEDNESDAY + days, distanceM: 10_000 } }).candidates;
    expect(Arr.map(at(3), (candidate) => [candidate.templateId, candidate.values])).toEqual([
      ["easy", { minutes: 30 }],
    ]);
    expect(at(2)).toEqual([]);
    expect(at(0)).toEqual([]);
  });

  it("gives a hard run up to 4 days and a long run up to 6 days before the race", () => {
    const rulesOf = (day: number, daysToRace: number) =>
      Arr.map(
        suggest({
          day,
          fitness: 80,
          weekBudget: 600,
          longestRunKm: 20,
          race: { day: day + daysToRace, distanceM: 21_097.5 },
        }).candidates,
        ({ rule }) => rule,
      );
    expect(rulesOf(MONDAY + 3, 4)).toContain("T5");
    expect(rulesOf(MONDAY + 4, 3)).toEqual(["race-week"]);
    expect(rulesOf(SATURDAY, 6)).toContain("T4");
    expect(rulesOf(SATURDAY, 5)).not.toContain("T4");
  });

  it("gives easy runs of 75 minutes, and of 30 and 40 minutes after a hard run", () => {
    const runner = { fitness: 80, weekBudget: 600 };
    const timesOf = (changes: Partial<TodayInput>) =>
      Arr.map(
        Arr.filter(
          suggest({ ...runner, ...changes }).candidates,
          ({ templateId }) => templateId === "easy" || templateId === "recovery",
        ),
        ({ values }) => values,
      );
    expect(timesOf({})).toEqual([{ minutes: 75 }]);
    expect(timesOf({ recorded: [run(WEDNESDAY - 1, { isHard: true })] })).toEqual([
      { minutes: 30 },
      { minutes: 40 },
    ]);
  });

  it("T4: stops at the longest run of a half marathon without a goal race", () => {
    const runner = { fitness: 200, weekBudget: 900, weekStartFitness: 130 };
    const { candidates } = suggest({
      ...runner,
      fourWeeksBeforeFitness: 130,
      day: SATURDAY,
      longestRunKm: 30,
    });
    expect(candidates[0]?.values).toEqual({ km: 24 });
  });

  it("reads the race week from the goal date, with and without weeks of a plan", () => {
    const at = (phase: TodayInput["phase"], raceDay: number) =>
      idsOf(suggest({ day: MONDAY, phase, race: { day: raceDay, distanceM: 10_000 } }));
    for (const phase of [null, "base", "race"] as const) {
      expect(at(phase, MONDAY + 6), `${phase}`).toEqual(["easy"]);
      expect(at(phase, MONDAY + 2), `${phase}`).toEqual([]);
      expect(at(phase, MONDAY + 7), `${phase}`).toEqual(["tempo", "easy"]);
    }
    expect(at("race", MONDAY - 1)).toEqual(["tempo", "easy"]);
  });

  it("gives nothing in a closed illness and recovery in a light one", () => {
    const illness = (capacityPct: number) => ({
      kind: "illness" as const,
      startDate: formatEpochDayToIsoDate(WEDNESDAY),
      endDate: formatEpochDayToIsoDate(WEDNESDAY),
      capacityPct,
    });
    expect(idsOf(suggest({ adaptations: [illness(0)] }))).toEqual([]);
    expect(idsOf(suggest({ adaptations: [illness(50)] }))).toEqual(["recovery", "easy"]);
  });

  it("T8 and T9: 500 random days have no candidate above the load limits", () => {
    for (let seed = 0; seed < 500; seed += 1) {
      const dice = diceOf(seed);
      const day = MONDAY + dice.int(0, 6);
      const input = today({
        day,
        fitness: dice.int(0, 120),
        form: dice.int(-50, 30),
        weekStartFitness: dice.int(0, 120),
        fourWeeksBeforeFitness: dice.int(0, 120),
        weekBudget: dice.int(0, 900),
        phase: dice.pick([null, "base", "build", "peak", "taper", "race"] as const),
        race: dice.chance(0.5) ? { day: day + dice.int(-3, 40), distanceM: 10_000 } : null,
        planLongKm: dice.pick([0, 0, 12, 30]),
        longestRunKm: dice.int(0, 40),
        recentRuns: dice.int(0, 30),
        recorded: Arr.makeBy(3, () =>
          run(day - dice.int(1, 14), { isHard: dice.chance(0.3), isLong: dice.chance(0.2) }),
        ),
        scheduled: [scheduled(day + dice.int(1, 6), { isHard: dice.chance(0.5) })],
      });
      const result = Effect.runSync(suggestToday(input));
      expect(result.candidates.length).toBeLessThanOrEqual(3);
      expect(new Set(idsOf(result)).size).toBe(result.candidates.length);
      for (const { templateId, totals } of result.candidates) {
        expect(totals.load, `seed ${seed}`).toBeLessThanOrEqual(result.loadLeft ?? 0);
        expect(totals.load).toBeLessThanOrEqual(Math.max(40, input.fitness * 1.5));
        if (isHardTemplate(templateId)) {
          expect(input.form).toBeGreaterThanOrEqual(-25);
        }
      }
    }
  });

  it("gives the same result 100 times", () => {
    const first = suggest({ phase: "build" });
    for (let index = 0; index < 100; index += 1) {
      expect(suggest({ phase: "build" })).toEqual(first);
    }
  });
});
