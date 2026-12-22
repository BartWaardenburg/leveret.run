import { describe, expect, it } from "@effect/vitest";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import type { Adaptation, AdaptationKind } from "@leveret/models/PlanAdaptation";
import * as Arr from "effect/Array";
import { illnessesOf, isPastBreaks } from "../src/generate/Readiness.ts";

/** A run on each day of the 40 days up to `last`. */
const dailyUntil = (last: number): ReadonlyArray<number> =>
  Arr.makeBy(40, (index) => last - 39 + index);

/** The days from the run on day 0 to the first day that can have a hard run, with a run each day. */
const waitOf = (
  before: ReadonlyArray<number>,
  illnesses: Parameters<typeof isPastBreaks>[1] = [],
): number => {
  const runDays = [...before, ...Arr.range(0, 60)];
  return Arr.findFirstIndex(Arr.range(0, 60), (day) => isPastBreaks(runDays, illnesses, day)).pipe(
    (found) => (found._tag === "Some" ? found.value : Number.POSITIVE_INFINITY),
  );
};

const adaptation = (kind: AdaptationKind, first: number, last: number): Adaptation => ({
  kind,
  startDate: formatEpochDayToIsoDate(first),
  endDate: formatEpochDayToIsoDate(last),
  capacityPct: 0,
});

describe("the days without a hard run after a break", () => {
  // A break ends with its second run, because it can have one run in it.
  it("are 14 after 14 days, 21 after 20 days, and never fewer after a longer break", () => {
    const waits = Arr.map(Arr.range(14, 180), (idle) => waitOf(dailyUntil(-idle - 1)));
    expect(Arr.dedupe(waits.slice(0, 6))).toEqual([15]);
    expect(Arr.dedupe(waits.slice(6))).toEqual([22]);
    // 12 days without a run and the run after them are 13 days.
    expect(waitOf(dailyUntil(-13))).toBe(0);
  });

  it("count a break with one run in it", () => {
    expect(waitOf([...dailyUntil(-22), -10])).toBe(21);
    expect(waitOf([...dailyUntil(-22), -10, -9])).toBe(0);
  });

  it("are those of a new runner when no earlier run is known", () => {
    expect(waitOf([])).toBe(28);
  });

  it("do not get fewer by a second break", () => {
    // The run on day 0 is the only one between day -22 and day 16.
    const runDays = [...dailyUntil(-22), 0, ...Arr.range(16, 40)];
    expect(isPastBreaks(runDays, [], 36)).toBe(false);
    expect(isPastBreaks(runDays, [], 37)).toBe(true);
  });
});

describe("the days without a hard run after an illness", () => {
  const waitAfter = (...adaptations: ReadonlyArray<Adaptation>): number =>
    waitOf(dailyUntil(-11), illnessesOf(adaptations));

  it("are 7 from the first run after 7 days or more", () => {
    expect(waitAfter(adaptation("illness", -10, -1))).toBe(7);
    expect(waitAfter(adaptation("illness", -10, -4))).toBe(7);
    expect(waitAfter(adaptation("illness", -10, -5))).toBe(0);
  });

  it("count two illnesses that touch as one", () => {
    expect(waitAfter(adaptation("illness", -6, -1), adaptation("illness", -10, -7))).toBe(7);
    expect(waitAfter(adaptation("illness", -5, -1), adaptation("illness", -10, -7))).toBe(0);
  });

  it("are none after a vacation or a missed week", () => {
    expect(waitAfter(adaptation("vacation", -10, -1))).toBe(0);
    expect(waitAfter(adaptation("missed_week", -10, -1))).toBe(0);
  });
});
