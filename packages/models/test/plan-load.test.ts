import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { computeFitnessSeries } from "../src/Fitness.ts";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "../src/IsoDate.ts";
import { type Adaptation, adaptationOfWeek } from "../src/PlanAdaptation.ts";
import {
  addableLoad,
  askedLoad,
  fitnessAfter,
  hasShortHistory,
  settledAverage,
  startLoad,
  startLoadPath,
  startSupport,
  supportAfter,
  wholeLoad,
  supportedLoad,
} from "../src/PlanLoad.ts";

const NO_RUNS = [0, 0, 0, 0, 0, 0, 0];

describe("the load limit of a plan week", () => {
  it("raises fitness 40 by 3.07 points in a week with a daily load of 60", () => {
    const rise = fitnessAfter(40, [60, 60, 60, 60, 60, 60, 60]) - 40;
    expect(rise).toBeCloseTo((60 - 40) * (1 - 0.976472 ** 7), 3);
    expect(rise).toBeCloseTo(3.07, 2);
  });

  it("allows a rise of 5 points when all load falls on the last day", () => {
    for (const fixed of [NO_RUNS, [80, 0, 40, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 150]]) {
      const added = addableLoad({ weekStart: 40, fourWeeksBefore: 40 }, fixed);
      const loads = Arr.map(fixed, (load, index) => load + (index === 6 ? added : 0));
      const series = computeFitnessSeries(
        Arr.map(loads, (load, index) => ({ date: formatEpochDayToIsoDate(20808 + index), load })),
        { fitness: 40 },
      );
      expect((series.at(-1)?.fitness ?? 0) - 40).toBeCloseTo(5, 9);
    }
  });

  it("allows less when fitness rose 16 points in the 3 weeks before", () => {
    const added = addableLoad({ weekStart: 56, fourWeeksBefore: 40 }, NO_RUNS);
    expect(fitnessAfter(56, [0, 0, 0, 0, 0, 0, added]) - 40).toBeCloseTo(18, 9);
  });

  it("allows nothing when the runs of the runner are already above the limit", () => {
    const loads = [300, 300, 0, 0, 0, 0, 0];
    expect(addableLoad({ weekStart: 40, fourWeeksBefore: 40 }, loads)).toBe(0);
  });
});

describe("a short history", () => {
  const fitnessOn = (day: number): number =>
    fitnessAfter(
      0,
      Arr.makeBy(day, () => 1),
    );

  it("raises fitness by 0.35 of the daily load up to day 42, and by 0.18 up to day 70", () => {
    expect(fitnessOn(42) - fitnessOn(14)).toBeCloseTo(0.349, 3);
    expect(fitnessOn(70) - fitnessOn(42)).toBeCloseTo(0.179, 3);
  });

  it("ends 70 days after the first run", () => {
    expect(hasShortHistory(931, 1000)).toBe(true);
    expect(hasShortHistory(930, 1000)).toBe(false);
    expect(hasShortHistory(null, 1000)).toBe(false);
  });

  it("gives a constant load as the settled average", () => {
    expect(settledAverage(fitnessOn(21) * 40, 21, 42)).toBeCloseTo(40, 9);
    expect(settledAverage(12, 0, 42)).toBe(12);
  });
});

describe("the load that a week asks for", () => {
  const path = startLoadPath(200, 10_000);

  it("rises by 6 % in a normal week, and holds above 24 weeks before the race", () => {
    expect(askedLoad(path, { kind: "normal", weeksToRace: 24 })).toBeCloseTo(212, 9);
    expect(askedLoad(path, { kind: "normal", weeksToRace: 25 })).toBe(200);
  });

  it("falls to the shares of the deload, taper and race weeks", () => {
    const peak = { ...path, highestLoad: 300 };
    expect(askedLoad(peak, { kind: "deload" })).toBeCloseTo(160, 9);
    expect(askedLoad(peak, { kind: "taper", index: 0 })).toBeCloseTo(225, 9);
    expect(askedLoad(peak, { kind: "taper", index: 1 })).toBeCloseTo(165, 9);
    expect(askedLoad(peak, { kind: "race" })).toBeCloseTo(120, 9);
  });

  it("starts at the load that keeps the fitness without a full history", () => {
    expect(startLoad(null, 30)).toBe(210);
    expect(startLoad(null, 0)).toBe(80);
    expect(startLoad(0, 30)).toBe(80);
  });

  it.each([
    [5000, 350],
    [5001, 400],
    [10_000, 400],
    [10_001, 500],
    [21_097.5, 500],
    [21_101, 600],
    [42_195, 600],
  ])("builds to its load for a race of %d m", (raceDistanceM, load) => {
    expect(startLoadPath(100, raceDistanceM).ceiling).toBe(load);
  });

  it("stops at the ceiling of the race distance, or 10 % above a higher start", () => {
    const normal = { kind: "normal", weeksToRace: 10 } as const;
    expect(askedLoad({ ...path, normalLoad: 390 }, normal)).toBe(400);
    expect(startLoadPath(500, 10_000).ceiling).toBeCloseTo(550, 9);
    expect(startLoadPath(100, 100_000).ceiling).toBe(600);
  });
});

describe("the load that the training supports", () => {
  const WEEK = { load: 300, planned: 280 };
  const NORMAL = { isNormal: true, isFirst: false, isShortHistory: false };
  const start = startSupport(300, 300 / 7, 300);
  const after = (done: number, factor = 1, support = start) =>
    supportAfter(support, WEEK, { isNormal: true, factor, supported: 300, done });

  it("is the full plan for a runner who does the planned runs", () => {
    expect(after(280)).toEqual({ share: 1, asked: 300, full: 300, lastShare: 1 });
    expect(supportedLoad(after(280), { load: 340, planned: 340 }, NORMAL)).toBe(340);
  });

  it("falls by 20 % for a week without a run, and never by more", () => {
    expect(after(0).share).toBeCloseTo(0.8, 9);
    expect(after(10).share).toBeCloseTo(0.8, 9);
    expect(after(0, 1, after(0)).share).toBeCloseTo(0.64, 9);
  });

  it("holds at 70 % for a runner who does 70 % of 70 %", () => {
    expect(after(280 * 0.7 * 0.7).share).toBeCloseTo(0.8, 9);
    expect(after(280 * 0.7 * 0.7, 1, { ...start, share: 0.7 }).share).toBeCloseTo(
      0.7 / Math.sqrt(0.97),
      9,
    );
  });

  it("takes nothing for the first week of an illness, and 20 % for the next one", () => {
    const first = after(0, 0);
    expect(first.share).toBe(1);
    expect(after(0, 0, first).share).toBeCloseTo(0.8, 9);
    // Half of the load during an adaptation of 50 % is all of it, but 10 % of 10 % is not.
    expect(after(140, 0.5).lastShare).toBe(1);
    expect(after(28, 0.1).lastShare).toBeLessThan(0.5);
  });

  it("rises by 10 % in a normal week, by 6 % with a short history, and not in a deload week", () => {
    const low = { share: 1, asked: 200, full: 300, lastShare: 1 };
    expect(supportedLoad(low, WEEK, NORMAL)).toBeCloseTo(220, 9);
    expect(supportedLoad(low, WEEK, { ...NORMAL, isShortHistory: true })).toBeCloseTo(212, 9);
    expect(supportedLoad(low, WEEK, { ...NORMAL, isFirst: true })).toBeCloseTo(212, 9);
    const deload = { load: 240, planned: 230 };
    expect(supportedLoad(low, deload, { ...NORMAL, isNormal: false })).toBeCloseTo(160, 9);
  });

  it("starts after a break at 80 % of the load that holds the fitness", () => {
    expect(startSupport(80, 27, 315).asked).toBeCloseTo(0.8 * 7 * 27, 9);
    expect(startSupport(80, 10, 315).asked).toBe(80);
    expect(startSupport(80, 60, 315).asked).toBe(315);
  });

  it("keeps a whole load that a calculation makes slightly lower", () => {
    expect(331 * (227 / 331)).toBeLessThan(227);
    expect(wholeLoad(331 * (227 / 331))).toBe(227);
    expect(wholeLoad(226.9)).toBe(226);
  });

  it("does not go below the lowest load of a plan", () => {
    const none = { share: 0.1, asked: 20, full: 300, lastShare: 0 };
    expect(supportedLoad(none, WEEK, NORMAL)).toBe(80);
    expect(supportedLoad(none, { load: 60, planned: 60 }, NORMAL)).toBe(60);
  });
});

describe("the effect of an adaptation on a week", () => {
  const MONDAY = "2026-12-21";
  const effectOn = (
    changes: Partial<Adaptation>,
    weeksLater = 0,
  ): { readonly factor: number; readonly isBRace: boolean } =>
    adaptationOfWeek(
      [
        {
          kind: "vacation",
          startDate: "2026-12-23",
          endDate: "2026-12-25",
          capacityPct: 30,
          ...changes,
        },
      ],
      (parseIsoDateToEpochDay(MONDAY) ?? 0) + weeksLater * 7,
    );

  it("takes the lost part of each day from the week", () => {
    expect(effectOn({}).factor).toBeCloseTo(1 - (3 / 7) * 0.7, 9);
    expect(effectOn({ endDate: "2026-12-28" }, 1).factor).toBeCloseTo(1 - (1 / 7) * 0.7, 9);
    expect(effectOn({ capacityPct: 140 }).factor).toBe(1);
  });

  it("eases the weeks after it by kind", () => {
    const after = (kind: Adaptation["kind"]) =>
      Arr.map([1, 2, 3], (week) => effectOn({ kind }, week).factor);
    expect(after("vacation")).toEqual([0.85, 1, 1]);
    expect(after("illness")).toEqual([0.7, 0.9, 1]);
    expect(after("missed_week")).toEqual([0.85, 1, 1]);
    expect(after("b_race")).toEqual([0.9, 1, 1]);
  });

  it("changes nothing before it, or with dates that are not in order", () => {
    expect(effectOn({}, -1)).toEqual({ factor: 1, isBRace: false });
    expect(effectOn({ endDate: "2026-12-22" })).toEqual({ factor: 1, isBRace: false });
    expect(effectOn({ endDate: "soon" })).toEqual({ factor: 1, isBRace: false });
  });

  it("marks only the week of a B-race, and multiplies two adaptations", () => {
    expect(effectOn({ kind: "b_race" }).isBRace).toBe(true);
    expect(effectOn({ kind: "b_race" }, 1).isBRace).toBe(false);
    const one = { startDate: "2026-12-21", endDate: "2026-12-27", capacityPct: 50 } as const;
    const both = adaptationOfWeek(
      [
        { kind: "vacation", ...one },
        { kind: "illness", ...one },
      ],
      parseIsoDateToEpochDay(MONDAY) ?? 0,
    );
    expect(both.factor).toBeCloseTo(0.25, 9);
  });
});
