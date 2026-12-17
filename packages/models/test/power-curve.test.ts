import { describe, expect, it } from "@effect/vitest";
import {
  buildLogSpacedDurations,
  computePowerCurve,
  POWER_CURVE_MODEL_VERSION,
  STANDARD_POWER_DURATIONS,
} from "../src/PowerCurve.ts";

/** Deterministic linear congruential generator for repeatable synthetic runs. */
const createPrng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return (): number => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

const isValidSample = (sample: number | null | undefined): sample is number =>
  sample !== null && sample !== undefined && Number.isFinite(sample) && sample >= 0;

const windowSumOrNull = (
  samples: ReadonlyArray<number | null>,
  start: number,
  duration: number,
): number | null => {
  let sum = 0;
  for (let offset = 0; offset < duration; offset += 1) {
    const sample = samples[start + offset];
    if (!isValidSample(sample)) {
      return null;
    }
    sum += sample;
  }
  return sum;
};

/** Slow O(n * d) reference implementation for oracle verification. */
const naiveBestMeanPower = (
  samples: ReadonlyArray<number | null>,
  duration: number,
): number | null => {
  let best = -1;
  for (let start = 0; start + duration <= samples.length; start += 1) {
    const sum = windowSumOrNull(samples, start, duration);
    if (sum !== null && sum > best) {
      best = sum;
    }
  }
  return best >= 0 ? best / duration : null;
};

describe("power curve model", () => {
  it("matches a slow O(n*d) naive oracle exactly on deterministic pseudo-random data with gaps", () => {
    const nextRand = createPrng(42);
    const samples: Array<number | null> = [];
    for (let i = 0; i < 600; i += 1) {
      const isPause = (i >= 180 && i < 205) || (i >= 410 && i < 425);
      if (isPause) {
        samples.push(null);
      } else {
        samples.push(Math.round(180 + nextRand() * 220));
      }
    }

    const result = computePowerCurve(samples);
    expect(result.modelVersion).toBe(POWER_CURVE_MODEL_VERSION);
    expect(result.points.length).toBeGreaterThan(20);

    for (let i = 0; i < result.points.length; i += 1) {
      const point = result.points[i];
      if (point === undefined) {
        continue;
      }
      const expected = naiveBestMeanPower(samples, point.durationSeconds);
      expect(expected).not.toBeNull();
      expect(point.watts).toBe(expected);
    }
  });

  it("treats null pauses as gaps rather than zeros and never bridges across them", () => {
    const samples: ReadonlyArray<number | null> = [
      300,
      300,
      300,
      300,
      300,
      null,
      null,
      300,
      300,
      300,
      300,
      300,
    ];
    const result = computePowerCurve(samples, [1, 5, 6, 10]);
    expect(result.points).toEqual([
      { durationSeconds: 1, watts: 300 },
      { durationSeconds: 5, watts: 300 },
    ]);
  });

  it("produces roughly 100 ascending unique log-spaced durations for a 1-hour run", () => {
    const durations = buildLogSpacedDurations(3600);
    expect(durations[0]).toBe(1);
    expect(durations[durations.length - 1]).toBe(3600);
    expect(durations.length).toBeGreaterThanOrEqual(80);
    expect(durations.length).toBeLessThanOrEqual(100);
    for (let i = 1; i < durations.length; i += 1) {
      expect(durations[i] ?? 0).toBeGreaterThan(durations[i - 1] ?? 0);
    }
  });

  it("holds each standard duration as an exact point of the canonical curve", () => {
    const durations: Array<number> = [];
    for (const point of computePowerCurve(Array.from({ length: 3600 }, () => 250)).points) {
      durations.push(point.durationSeconds);
    }
    for (const standard of STANDARD_POWER_DURATIONS) {
      expect(durations).toContain(standard);
    }
  });

  it("handles empty, all-null, and non-finite inputs without NaN or throwing", () => {
    expect(computePowerCurve([]).points).toEqual([]);
    expect(
      computePowerCurve([null, null, Number.NaN, Number.POSITIVE_INFINITY, -50]).points,
    ).toEqual([]);
    expect(buildLogSpacedDurations(0)).toEqual([]);
    expect(buildLogSpacedDurations(Number.NaN)).toEqual([]);
    expect(buildLogSpacedDurations(1)).toEqual([1]);
  });
});
