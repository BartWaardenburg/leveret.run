import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { heldRaceSeconds, paceRace, raceBalance } from "../src/RaceBalance.ts";

/** Made numbers. They test the arithmetic and say nothing about a runner. */
const RUNNER = { cpWatts: 250, wPrimeJoules: 15_000 };

const SPEED_PER_WATT = 0.016;

const EVEN = [
  { distanceM: 5000, share: 1 },
  { distanceM: 5000, share: 1 },
];

const INVALID_PARTS = [
  ["no distance", { distanceM: 0, share: 1 }],
  ["a negative distance", { distanceM: -1000, share: 1 }],
  ["no share", { distanceM: 1000, share: 0 }],
  ["a negative share", { distanceM: 1000, share: -1 }],
  ["a share that is not a number", { distanceM: 1000, share: Number.NaN }],
] as const;

/** A split of a power for a time, at the speed per watt of the made runner. */
const split = (powerWatts: number, seconds: number) => ({
  powerWatts,
  seconds,
  distanceM: powerWatts * SPEED_PER_WATT * seconds,
});

describe("paceRace", () => {
  it("gives each split the power, the time and the speed of its share", () => {
    const splits = paceRace(
      [
        { distanceM: 5000, share: 0.98 },
        { distanceM: 5000, share: 1.02 },
      ],
      2400,
      SPEED_PER_WATT,
    );
    expect(Arr.reduce(splits, 0, (sum, { seconds }) => sum + seconds)).toBeCloseTo(2400, 6);
    const [first, last] = splits;
    expect((last?.powerWatts ?? 0) / (first?.powerWatts ?? 1)).toBeCloseTo(1.02 / 0.98, 9);
    for (const { distanceM, seconds, powerWatts } of splits) {
      expect(distanceM / seconds).toBeCloseTo(powerWatts * SPEED_PER_WATT, 9);
    }
  });

  it("gives no split for a time or an economy that is not positive", () => {
    expect(paceRace(EVEN, 0, SPEED_PER_WATT)).toEqual([]);
    expect(paceRace(EVEN, 2400, 0)).toEqual([]);
    expect(paceRace(EVEN, Number.NaN, SPEED_PER_WATT)).toEqual([]);
  });

  it.each(INVALID_PARTS)("gives no split for a part with %s", (_name, part) => {
    expect(paceRace([...EVEN, part], 2400, SPEED_PER_WATT)).toEqual([]);
  });
});

describe("raceBalance", () => {
  it("drains the W' by the watts above the CP and keeps it full below the CP", () => {
    const balance = raceBalance([split(240, 600), split(260, 600), split(250, 600)], RUNNER);
    expect(balance.leftJoules).toEqual([15_000, 9000, 9000]);
    expect(balance.emptyAtM).toBeNull();
  });

  it("recovers below the CP with the time constant of Skiba 2012", () => {
    const balance = raceBalance([split(270, 500), split(200, 300)], RUNNER);
    const tau = 546 * Math.exp(-0.01 * 50) + 316;
    expect(balance.leftJoules[1]).toBeCloseTo(15_000 - 10_000 * Math.exp(-300 / tau), 6);
  });

  it("names the place where the W' is empty, inside a split", () => {
    const first = split(250, 1000);
    const balance = raceBalance([first, split(280, 1000), split(200, 1000)], RUNNER);
    // 15 kJ at 30 W above the CP last 500 s.
    expect(balance.emptyAtM).toBeCloseTo(first.distanceM + 280 * SPEED_PER_WATT * 500, 6);
    // A runner with an empty W' cannot run the rest of the plan.
    expect(balance.leftJoules).toEqual([15_000, 0, 0]);
  });

  it("holds a plan that empties the W' exactly at the finish", () => {
    expect(raceBalance([split(280, 500)], RUNNER)).toEqual({ leftJoules: [0], emptyAtM: null });
  });

  it.each([-15_000, Number.NaN])("counts a W' of %s as an empty W'", (wPrimeJoules) => {
    const first = split(250, 1000);
    const balance = raceBalance([first, split(280, 1000)], { cpWatts: 250, wPrimeJoules });
    expect(balance).toEqual({ leftJoules: [0, 0], emptyAtM: first.distanceM });
  });
});

describe("heldRaceSeconds", () => {
  it("gives the time of the critical power model for an even race", () => {
    // distance = k * (CP * t + W'), so t = (distance / k - W') / CP.
    const expected = (10_000 / SPEED_PER_WATT - 15_000) / 250;
    const seconds = heldRaceSeconds(EVEN, SPEED_PER_WATT, RUNNER);
    expect(seconds).toBeCloseTo(expected, 1);
  });

  it("gives a time that the W' holds, and one second less that it does not hold", () => {
    const plan = [
      { distanceM: 1000, share: 0.98 },
      { distanceM: 3000, share: 1 },
      { distanceM: 1000, share: 1.02 },
    ];
    const seconds = heldRaceSeconds(plan, SPEED_PER_WATT, RUNNER) ?? 0;
    const emptyAt = (time: number): number | null =>
      raceBalance(paceRace(plan, time, SPEED_PER_WATT), RUNNER).emptyAtM;
    expect(emptyAt(seconds)).toBeNull();
    expect(emptyAt(seconds - 1)).not.toBeNull();
  });

  it("gives the time at the CP for a runner without a W'", () => {
    const seconds = heldRaceSeconds(EVEN, SPEED_PER_WATT, { cpWatts: 250, wPrimeJoules: 0 });
    expect(seconds).toBeCloseTo(10_000 / (250 * SPEED_PER_WATT), 1);
  });

  it("gives null without a CP, an economy or a split", () => {
    expect(heldRaceSeconds(EVEN, SPEED_PER_WATT, { cpWatts: 0, wPrimeJoules: 15_000 })).toBeNull();
    expect(heldRaceSeconds(EVEN, 0, RUNNER)).toBeNull();
    expect(heldRaceSeconds([], SPEED_PER_WATT, RUNNER)).toBeNull();
  });

  it.each(INVALID_PARTS)("gives null for a part with %s", (_name, part) => {
    expect(heldRaceSeconds([...EVEN, part], SPEED_PER_WATT, RUNNER)).toBeNull();
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("gives null for a W' of %s", (joules) => {
    const runner = { cpWatts: 250, wPrimeJoules: joules };
    expect(heldRaceSeconds(EVEN, SPEED_PER_WATT, runner)).toBeNull();
  });

  it("ends the search for a race that is too long for the tolerance", () => {
    const seconds = heldRaceSeconds([{ distanceM: 1e25, share: 1 }], SPEED_PER_WATT, RUNNER);
    expect(seconds).toBeGreaterThan(0);
  });
});
