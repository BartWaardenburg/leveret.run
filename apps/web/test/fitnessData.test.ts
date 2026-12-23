import { describe, expect, it } from "@effect/vitest";
import type { CpHistoryEntry, FitnessDailyPoint, RunSummary } from "@leveret/contract/Runs";
import { DEFAULT_ZONE_BOUNDARIES_PCT } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  changeText,
  cpDetailText,
  type CpPoint,
  cpPoints,
  cpRange,
  type CpRow,
  newestCpChange,
  sevenDayChange,
  wholeText,
  withCurrentFit,
  zoneShift,
} from "../src/app/pages/fitness/data.ts";
import { criticalPowerFit } from "../src/app/runStats.ts";
import { sampleRun } from "./apiFake.ts";
import { seasonRuns } from "./seasonFake.ts";

/** A day of the series with a fitness of `fitness`. */
const day = (index: number, fitness: number): FitnessDailyPoint => ({
  date: `2026-12-${Str.padStart(2, "0")(String(index + 1))}`,
  load: 0,
  fitness,
  fatigue: 0,
  form: 0,
});

/** A CP history point with a Leveret CP, a Stryd CP and its change. */
const point = (
  date: string,
  leveretCpWatts: number | null,
  change: number | null,
  strydCpWatts: number | null = null,
): CpPoint => {
  const entry: CpHistoryEntry = { date, leveretCpWatts, strydCpWatts, runId: `run_${date}` };
  return { entry, source: "auto", efforts: [], change };
};

/** One of two runs of a day that both have the new CP, with its bests at 3, 12 and 20 minutes. */
const dayRun = (runId: string, watts: ReadonlyArray<number | null>): CpPoint => ({
  entry: { date: "2026-12-03", leveretCpWatts: 295, strydCpWatts: null, runId },
  source: "auto",
  efforts: Arr.map([180, 720, 1200], (seconds, index) => ({
    seconds,
    watts: watts[index] ?? null,
  })),
  change: null,
});

/** A history row without a fit. */
const row = (provenance: CpPoint, previousDate: string | null): CpRow => ({
  provenance,
  fit: null,
  previousDate,
});

describe("sevenDayChange", () => {
  it("gives the change over the last seven days", () => {
    const series = Arr.makeBy(8, (index) => day(index, 30 + index * 2));
    expect(sevenDayChange(series, (entry) => entry.fitness)).toBe(14);
  });

  it("gives null for a series shorter than eight days", () => {
    const series = Arr.makeBy(7, (index) => day(index, 30));
    expect(sevenDayChange(series, (entry) => entry.fitness)).toBeNull();
  });

  it("gives null when a value is not finite", () => {
    const series = Arr.makeBy(8, (index) => day(index, index === 0 ? Number.NaN : 30));
    expect(sevenDayChange(series, (entry) => entry.fitness)).toBeNull();
  });
});

describe("the number texts", () => {
  it("writes a whole number with a true minus sign", () => {
    expect(wholeText(-16.6)).toBe("\u221217");
    expect(wholeText(42.4)).toBe("42");
    expect(wholeText(null)).toBe("-");
  });

  it("writes a change with its sign", () => {
    expect(changeText(6.6)).toBe("+7");
    expect(changeText(-4.2)).toBe("\u22124");
    expect(changeText(0.3)).toBe("0");
  });
});

describe("cpPoints", () => {
  it("keeps the first CP and each CP that changes", () => {
    const rows = [
      point("2026-12-10", 290, 0.2),
      point("2026-12-08", 290, 5),
      point("2026-12-01", 285, 0),
      point("2026-11-20", 285, null),
      point("2026-11-18", null, null, 270),
    ];
    expect(Arr.map(cpPoints(rows, []), (entry) => entry.entry.date)).toStrictEqual([
      "2026-12-08",
      "2026-11-20",
    ]);
  });

  it("gives the change between the whole watts that the page shows", () => {
    const rows = [
      point("2026-12-20", 295.4, null),
      point("2026-12-10", 259.7, null),
      point("2026-12-05", 258.9, null),
      point("2026-12-03", 258.4, null),
      point("2026-12-01", 257.9, null),
    ];
    expect(Arr.map(cpPoints(rows, []), ({ entry, change }) => [entry.date, change])).toStrictEqual([
      ["2026-12-20", 35],
      ["2026-12-10", 1],
      ["2026-12-05", 1],
      ["2026-12-01", null],
    ]);
  });

  it("counts from the shown CP when a small step is hidden", () => {
    const rows = [
      point("2026-12-20", 295, null),
      point("2026-12-10", 258.4, null),
      point("2026-12-01", 257.6, null),
    ];
    expect(Arr.map(cpPoints(rows, []), ({ entry, change }) => [entry.date, change])).toStrictEqual([
      ["2026-12-20", 37],
      ["2026-12-01", null],
    ]);
  });

  /** A run on a day with its best powers at some durations in seconds. */
  const runWith = (
    id: string,
    day: string,
    bests: Readonly<Record<string, number>>,
  ): RunSummary => ({
    ...sampleRun,
    id,
    startedAt: Date.parse(`${day}T08:00:00.000Z`),
    bestPowers: Arr.map(Rec.toEntries(bests), ([seconds, watts]) => ({
      durationSec: Number(seconds),
      watts,
    })),
  });
  const base = runWith("base", "2026-11-20", { 180: 300, 300: 290, 720: 265, 1200: 255 });
  const before = point("2026-11-20", 258, null);

  it("shows the hard run of a day with two runs, in each order of the history", () => {
    const easy = dayRun("easy", [204, 204, 204]);
    const hard = dayRun("hard", [365, 318, null]);
    const runs = [
      base,
      runWith("easy", "2026-12-03", { 180: 204, 720: 204, 1200: 204 }),
      runWith("hard", "2026-12-03", { 180: 365, 300: 345, 720: 318 }),
    ];
    for (const day of [
      [easy, hard],
      [hard, easy],
    ]) {
      const [newest] = cpPoints([...day, before], runs);
      expect(newest?.entry.runId).toBe("hard");
      expect(newest?.change).toBe(37);
      expect(Arr.map(newest?.efforts ?? [], ({ watts }) => watts)).toStrictEqual([365, 318, null]);
    }
  });

  it("shows the short test that changed the fit, not the long run with more bests of the day", () => {
    const long = dayRun("long", [200, 200, 200]);
    const test = dayRun("test", [330, 190, null]);
    const runs = [
      base,
      runWith("long", "2026-12-03", { 180: 200, 720: 200, 1200: 200 }),
      runWith("test", "2026-12-03", { 180: 330, 720: 190 }),
    ];
    for (const day of [
      [long, test],
      [test, long],
    ]) {
      expect(cpPoints([...day, before], runs)[0]?.entry.runId).toBe("test");
    }
  });

  it("keeps the Stryd points when no point has a Leveret CP", () => {
    const rows = [point("2026-12-10", null, null, 280), point("2026-12-01", null, null, null)];
    expect(Arr.map(cpPoints(rows, []), (entry) => entry.entry.date)).toStrictEqual(["2026-12-10"]);
  });
});

describe("cpRange", () => {
  it("widens the CPs to whole tens", () => {
    const rows = [
      row(point("2026-12-08", 288, 7), null),
      row(point("2026-11-20", 281, null), null),
    ];
    expect(cpRange(rows)).toStrictEqual({ low: 280, high: 290 });
  });

  it("widens one flat CP by ten on each side", () => {
    expect(cpRange([row(point("2026-12-08", 290, null), null)])).toStrictEqual({
      low: 280,
      high: 300,
    });
  });

  it("gives null without a Leveret CP", () => {
    expect(cpRange([row(point("2026-12-08", null, null, 280), null)])).toBeNull();
  });
});

describe("cpDetailText", () => {
  const fitted: CpRow = {
    provenance: point("2026-10-15", 288, 6.6),
    fit: { cpWatts: 288, wPrimeKj: 18.64, standardErrorPct: 1.2, effortCount: 3 },
    previousDate: "2026-10-01",
  };

  it("names the change since the CP before and W\u2032 of a fitted CP", () => {
    expect(cpDetailText("fitted", fitted)).toStrictEqual({
      text: "+7 W since 1 Oct, W\u2032 18.6 kJ",
      rising: true,
    });
  });

  it("does not mark a CP that fell as rising", () => {
    const fell = { ...fitted, provenance: point("2026-10-15", 280, -4), fit: null };
    expect(cpDetailText("fitted", fell)).toStrictEqual({
      text: "\u22124 W since 1 Oct",
      rising: false,
    });
  });

  it("names a manual CP", () => {
    expect(cpDetailText("manual", fitted)).toStrictEqual({
      text: "Manual, W\u2032 18.6 kJ",
      rising: false,
    });
  });

  it("gives null for a first CP without a fit", () => {
    expect(cpDetailText("fitted", row(point("2026-10-15", 288, null), null))).toBeNull();
  });
});

describe("withCurrentFit", () => {
  const fit = criticalPowerFit(seasonRuns);
  if (fit === null) {
    return expect.unreachable("the season runs give a fit");
  }
  const rows = [
    row(point("2026-12-15", null, null, 300), null),
    row(point("2026-12-12", Math.round(fit.cpWatts), 6), "2026-11-01"),
    row(point("2026-11-01", 280, null), null),
  ];

  it("puts the fit of all runs on the newest CP when it gives that CP", () => {
    const result = withCurrentFit(rows, seasonRuns, Math.round(fit.cpWatts));
    expect(Arr.map(result, (entry) => entry.fit)).toStrictEqual([null, fit, null]);
  });

  it("keeps the rows when the fit gives another CP", () => {
    expect(withCurrentFit(rows, seasonRuns, Math.round(fit.cpWatts) + 10)).toBe(rows);
  });

  it("keeps the rows without runs", () => {
    expect(withCurrentFit(rows, [], Math.round(fit.cpWatts))).toBe(rows);
  });
});

describe("newestCpChange", () => {
  const entry = (date: string, leveretCpWatts: number | null): CpHistoryEntry => ({
    date,
    leveretCpWatts,
    strydCpWatts: null,
    runId: `run_${date}`,
  });

  it("gives the change of the newest CP point, past repeats of the same CP", () => {
    const history = [
      entry("2026-11-01", 296),
      entry("2026-11-08", 301),
      entry("2026-11-15", 301),
      entry("2026-11-22", null),
    ];
    expect(newestCpChange(history)).toBe(5);
  });

  it("gives null for a first CP", () => {
    expect(newestCpChange([entry("2026-11-01", 296)])).toBeNull();
  });
});

describe("zoneShift", () => {
  it("shifts the threshold zone from the current to the new CP", () => {
    expect(zoneShift(DEFAULT_ZONE_BOUNDARIES_PCT, 305, 308)).toStrictEqual({
      id: "Z4",
      from: { min: 284, max: 305 },
      to: { min: 286, max: 308 },
    });
  });

  it("uses the boundaries that it gets", () => {
    expect(zoneShift([75, 85, 95, 100], 275, 301)).toStrictEqual({
      id: "Z4",
      from: { min: 261, max: 275 },
      to: { min: 286, max: 301 },
    });
  });
});
