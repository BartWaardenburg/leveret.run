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
  returnStartLoad,
  returnTo,
  settledAverage,
  startLoadPath,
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
  const path = startLoadPath(200, 30, 10_000);

  it("rises by 6 % in a normal week, and holds above 24 weeks before the race", () => {
    expect(askedLoad(path, { kind: "normal", weeksToRace: 24 })).toBeCloseTo(212, 9);
    expect(askedLoad(path, { kind: "normal", weeksToRace: 25 })).toBe(200);
  });

  it("rises back to the load before a break at any time, and then holds", () => {
    const early = { kind: "normal", weeksToRace: 40 } as const;
    const back = returnTo(path, 250);
    expect(askedLoad(back, early)).toBeCloseTo(220, 9);
    expect(askedLoad({ ...back, normalLoad: 240 }, early)).toBe(250);
    expect(askedLoad({ ...back, normalLoad: 260 }, early)).toBe(260);
    // In the last 24 weeks the higher of the two rises counts.
    const late = { kind: "normal", weeksToRace: 24 } as const;
    expect(askedLoad(back, late)).toBeCloseTo(220, 9);
    expect(askedLoad({ ...back, normalLoad: 250 }, late)).toBeCloseTo(265, 9);
    // Without a limit on fitness the way back takes the normal rise.
    expect(askedLoad(back, early, true)).toBeCloseTo(212, 9);
    // The way back does not stop at the highest load of the distance.
    expect(returnTo(path, 500).ceiling).toBeCloseTo(550, 9);
    expect(returnTo(path, 0)).toEqual(path);
  });

  it("starts the way back at 80 % of the load that holds the fitness", () => {
    expect(returnStartLoad(80, 27, 315)).toBeCloseTo(0.8 * 7 * 27, 9);
    expect(returnStartLoad(80, 10, 315)).toBe(80);
    expect(returnStartLoad(80, 60, 315)).toBe(315);
  });

  it("falls to the shares of the deload, taper and race weeks", () => {
    const peak = { ...path, highestLoad: 300 };
    expect(askedLoad(peak, { kind: "deload" })).toBeCloseTo(160, 9);
    expect(askedLoad(peak, { kind: "taper", index: 0 })).toBeCloseTo(225, 9);
    expect(askedLoad(peak, { kind: "taper", index: 1 })).toBeCloseTo(165, 9);
    expect(askedLoad(peak, { kind: "race" })).toBeCloseTo(120, 9);
  });

  it("starts at the load that keeps the fitness without a full history", () => {
    expect(startLoadPath(null, 30, 10_000).normalLoad).toBe(210);
    expect(startLoadPath(null, 0, 10_000).normalLoad).toBe(80);
    expect(startLoadPath(0, 30, 10_000).normalLoad).toBe(80);
  });

  it("stops at the ceiling of the race distance, or 10 % above a higher start", () => {
    const normal = { kind: "normal", weeksToRace: 10 } as const;
    expect(askedLoad({ ...path, normalLoad: 390 }, normal)).toBe(400);
    expect(startLoadPath(500, 70, 10_000).ceiling).toBeCloseTo(550, 9);
    expect(startLoadPath(100, 14, 100_000).ceiling).toBe(600);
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
