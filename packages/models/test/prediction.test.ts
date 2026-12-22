import { describe, expect, it } from "@effect/vitest";
import {
  danielsSeconds,
  danielsValue,
  type EconomyRun,
  type Prediction,
  PREDICTION_MODEL,
  type PredictionInput,
  type PredictionModel,
  predictRace,
  requiredCpWatts,
  riegelSeconds,
} from "../src/Prediction.ts";
import { RACE_POWER_TABLE, tenKmPowerShare } from "../src/RacePowerTable.ts";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "../src/IsoDate.ts";

const HALF_MARATHON_M = 21_097.5;

/** Made numbers. They test the arithmetic and say nothing about a runner. */
const CALIBRATION = {
  tenKmShareOfCp: 1,
  publishedErrorShare: { toHalfMarathon: 0.1, aboveHalfMarathon: 0.2 },
};

const MODEL: PredictionModel = { version: "made", calibration: CALIBRATION };

const AS_OF = "2026-06-30";

/** The day `days` before the prediction. */
const daysAgo = (days: number): string =>
  formatEpochDayToIsoDate((parseIsoDateToEpochDay(AS_OF) ?? 0) - days);

/** A run of an hour at a speed per watt. */
const economyRun = (
  speedPerWatt: number,
  averagePowerW = 250,
  overrides: Partial<EconomyRun> = {},
): EconomyRun => ({
  date: daysAgo(10),
  durationSec: 3600,
  averagePowerW,
  averageSpeedMps: speedPerWatt * averagePowerW,
  ...overrides,
});

const repeat = <A>(count: number, value: A): ReadonlyArray<A> =>
  Array.from({ length: count }, () => value);

const inputOf = (overrides: Partial<PredictionInput> = {}): PredictionInput => ({
  asOf: AS_OF,
  distanceM: HALF_MARATHON_M,
  cpWatts: 280,
  runs: repeat(12, economyRun(0.0145)),
  efforts: [],
  ownErrors: [],
  ...overrides,
});

const predicted = (input: PredictionInput, model = MODEL): Prediction => {
  const result = predictRace(input, model);
  expect(result.status).toBe("predicted");
  return result.status === "predicted" ? result : expect.unreachable();
};

describe("the race power table of Stryd", () => {
  it.each([
    [800, 128.5],
    [1600, 116],
    [3000, 109.4],
    [4000, 106.1],
    [5000, 103.8],
    [10_000, 100],
    [21_100, 94.6],
    [42_200, 89.9],
  ])("gives the published percent for %d m", (distanceM, pct) => {
    expect(Math.abs(tenKmPowerShare(distanceM) - pct / 100)).toBeLessThan(0.001);
  });

  it("holds the published rows only", () => {
    expect(RACE_POWER_TABLE).toHaveLength(8);
  });

  it("stays within 1.8 points of the line that the article gives from 10 km to the marathon", () => {
    for (const km of [15, 21.1, 30, 35, 42.2]) {
      const line = -0.325 * km + 103.25;
      expect(Math.abs(tenKmPowerShare(km * 1000) * 100 - line)).toBeLessThan(1.8);
    }
  });

  it("keeps the share of the first and the last row outside the table", () => {
    expect(tenKmPowerShare(400)).toBe(1.285);
    expect(tenKmPowerShare(50_000)).toBeCloseTo(0.899, 10);
  });
});

describe("the reference values", () => {
  it("gives the Daniels value of 10 km in 48.2 minutes", () => {
    expect(Math.abs(danielsValue(10_000, 48.2 * 60) - 41.8)).toBeLessThan(0.1);
  });

  it("gives a Daniels time with the same value", () => {
    const seconds = danielsSeconds({ distanceM: 10_000, seconds: 2892 }, HALF_MARATHON_M);
    expect(danielsValue(HALF_MARATHON_M, seconds ?? 0)).toBeCloseTo(danielsValue(10_000, 2892), 6);
  });

  it("gives no Daniels time for an effort that no race speed matches", () => {
    expect(danielsSeconds({ distanceM: 5000, seconds: 60 }, 10_000)).toBeNull();
  });

  it("gives the Riegel time of the half marathon from 10 km in 40:00", () => {
    const seconds = riegelSeconds({ distanceM: 10_000, seconds: 2400 }, HALF_MARATHON_M);
    expect(Math.abs(seconds - 5295)).toBeLessThanOrEqual(1);
  });

  it("uses the effort with the fastest Riegel time inside the window and below the distance", () => {
    const result = predicted(
      inputOf({
        efforts: [
          { date: daysAgo(5), distanceM: 5000, seconds: 1500 },
          { date: daysAgo(5), distanceM: 10_000, seconds: 2400 },
          { date: daysAgo(91), distanceM: 10_000, seconds: 1800 },
          { date: daysAgo(-1), distanceM: 10_000, seconds: 1800 },
          { date: daysAgo(5), distanceM: 1000, seconds: 150 },
          { date: daysAgo(5), distanceM: HALF_MARATHON_M, seconds: 4000 },
        ],
      }),
    );
    expect(result.riegelSeconds).toBeCloseTo(5295.37, 1);
    expect(danielsValue(HALF_MARATHON_M, result.danielsSeconds ?? 0)).toBeCloseTo(
      danielsValue(10_000, 2400),
      6,
    );
  });

  it("has no reference without an effort", () => {
    expect(predicted(inputOf())).toMatchObject({ riegelSeconds: null, danielsSeconds: null });
  });
});

describe("the predicted time", () => {
  it("equals the hand computation for the made runner", () => {
    const result = predicted(inputOf());
    // 21 097.5 m / (0.0145 * 280 W * 0.946012), with the share on the line between 10 km and 21.1 km.
    expect(result.seconds).toBeCloseTo(5492.98, 1);
    expect(result.powerWatts).toBeCloseTo(264.88, 1);
  });

  it("comes back to the critical power through the target time", () => {
    for (const distanceM of [5000, 10_000, HALF_MARATHON_M, 42_195]) {
      const { seconds, speedPerWatt } = predicted(inputOf({ distanceM }));
      const watts = requiredCpWatts(distanceM, seconds, speedPerWatt, CALIBRATION) ?? 0;
      expect(Math.abs(watts - 280) / 280).toBeLessThan(0.001);
    }
    expect(requiredCpWatts(10_000, 0, 0.0145, CALIBRATION)).toBeNull();
  });

  it("uses the runs near race effort when 3 or more exist", () => {
    const near = repeat(3, economyRun(0.015, 196));
    const easy = repeat(9, economyRun(0.012, 195));
    expect(predicted(inputOf({ runs: [...easy, ...near] })).speedPerWatt).toBeCloseTo(0.015, 10);
    expect(predicted(inputOf({ runs: [...easy, ...near.slice(1)] })).speedPerWatt).toBeCloseTo(
      0.012,
      10,
    );
  });

  it.each([
    ["a short run", { durationSec: 1199 }],
    ["a run without power", { averagePowerW: 0 }],
    ["a run without speed", { averageSpeedMps: 0 }],
    ["a run before the window", { date: daysAgo(91) }],
    ["a later run", { date: daysAgo(-1) }],
    ["a run without a calendar day", { date: "2026-02-30" }],
  ])("does not count %s", (_name, overrides) => {
    const runs = [...repeat(2, economyRun(0.0145)), economyRun(0.0145, 250, overrides)];
    expect(predictRace(inputOf({ runs }), MODEL)).toEqual({
      status: "refused",
      reason: "too-few-runs",
    });
  });

  it("counts a run on the first and on the last day of the window", () => {
    const runs = [
      economyRun(0.0145),
      economyRun(0.0145, 250, { date: daysAgo(90) }),
      economyRun(0.0145, 250, { date: daysAgo(0) }),
    ];
    expect(predicted(inputOf({ runs })).speedPerWatt).toBeCloseTo(0.0145, 10);
  });

  it("refuses without a critical power, a known day or a distance in range", () => {
    const reasonOf = (overrides: Partial<PredictionInput>): string => {
      const result = predictRace(inputOf(overrides), MODEL);
      return result.status === "refused" ? result.reason : result.status;
    };
    expect(reasonOf({ cpWatts: null })).toBe("no-cp");
    expect(reasonOf({ cpWatts: 0 })).toBe("no-cp");
    expect(reasonOf({ asOf: "unknown" })).toBe("too-few-runs");
    expect(reasonOf({ distanceM: 2999 })).toBe("distance-out-of-range");
    expect(reasonOf({ distanceM: 50_001 })).toBe("distance-out-of-range");
    expect(reasonOf({ distanceM: Number.NaN })).toBe("distance-out-of-range");
    expect(reasonOf({ distanceM: 3000 })).toBe("predicted");
    expect(reasonOf({ distanceM: 50_000 })).toBe("predicted");
  });

  it.each([
    [10_000, 1, 1.04],
    [21_097.5, 0.94, 0.98],
    [42_195, 0.88, 0.93],
  ])("has a power for %d m in the published range of Palladino", (distanceM, low, high) => {
    const share = predicted(inputOf({ distanceM }), PREDICTION_MODEL).powerWatts / 280;
    expect(share).toBeGreaterThanOrEqual(low);
    expect(share).toBeLessThanOrEqual(high);
  });
});

describe("the range", () => {
  it("equals the hand quantiles of 6 own errors", () => {
    // Sorted: -0.04 -0.02 0 0.01 0.03 0.05. The 10 % quantile is at position 0.5, the 90 % one at 4.5.
    const result = predicted(inputOf({ ownErrors: [0.03, -0.04, 0.01, 0.05, -0.02, 0] }));
    expect(result.rangeSource).toBe("own-races");
    expect(result.lowSeconds).toBeCloseTo(result.seconds * Math.exp(-0.03), 6);
    expect(result.highSeconds).toBeCloseTo(result.seconds * Math.exp(0.04), 6);
  });

  it("uses the published share of the distance class with 4 own errors", () => {
    const half = predicted(inputOf({ ownErrors: [0.5, 0.5, 0.5, 0.5] }));
    expect(half.rangeSource).toBe("published");
    expect(half.lowSeconds / half.seconds).toBeCloseTo(0.9, 10);
    expect(half.highSeconds / half.seconds).toBeCloseTo(1.1, 10);
    const marathon = predicted(inputOf({ distanceM: 42_195 }));
    expect(marathon.lowSeconds / marathon.seconds).toBeCloseTo(0.8, 10);
    expect(marathon.highSeconds / marathon.seconds).toBeCloseTo(1.2, 10);
  });

  it("has the published error share of the server model before 5 own races", () => {
    const half = predicted(inputOf(), PREDICTION_MODEL);
    expect(half.highSeconds / half.seconds).toBeCloseTo(1.08, 10);
    const marathon = predicted(inputOf({ distanceM: 42_195 }), PREDICTION_MODEL);
    expect(marathon.lowSeconds / marathon.seconds).toBeCloseTo(0.88, 10);
  });

  it("holds the predicted time when each own race was slower", () => {
    const result = predicted(inputOf({ ownErrors: [0.02, 0.03, 0.04, 0.05, 0.06] }));
    expect(result.lowSeconds).toBe(result.seconds);
    expect(result.highSeconds).toBeGreaterThan(result.seconds);
  });

  it("holds the predicted time for 500 made inputs", () => {
    let seed = 17;
    /** A repeatable number from 0 to 1 (a linear congruential generator). */
    const next = (): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    for (let round = 0; round < 500; round += 1) {
      const result = predicted(
        inputOf({
          distanceM: 3000 + next() * 47_000,
          cpWatts: 100 + next() * 400,
          runs: Array.from({ length: 3 + Math.floor(next() * 20) }, () =>
            economyRun(0.01 + next() * 0.01, 100 + next() * 300),
          ),
          ownErrors: Array.from({ length: Math.floor(next() * 12) }, () => next() * 0.4 - 0.2),
        }),
      );
      expect(result.lowSeconds).toBeLessThanOrEqual(result.seconds);
      expect(result.highSeconds).toBeGreaterThanOrEqual(result.seconds);
    }
  });
});
