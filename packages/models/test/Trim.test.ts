import { describe, expect, it } from "@effect/vitest";
import {
  MIN_TRIM_DURATION_SEC,
  sliceSampleColumns,
  summarizeRunColumns,
  trimRunSamples,
  validateTrimRange,
  type RunTrimSampleColumns,
} from "../src/Trim.ts";

const syntheticSampleForSecond = (
  second: number,
): { readonly speed: number; readonly power: number; readonly hr: number } => {
  if (second < 60) {
    return { speed: 3.0, power: 220, hr: 135 };
  }
  if (second > 300) {
    return { speed: 2.5, power: 200, hr: 130 };
  }
  return { speed: 4.0, power: 300, hr: 160 };
};

const makeSyntheticColumns = (lengthSec: number): RunTrimSampleColumns => {
  const elapsedSec: Array<number> = [];
  const powerW: Array<number | null> = [];
  const heartRateBpm: Array<number | null> = [];
  const speedMps: Array<number | null> = [];
  const cadenceSpm: Array<number | null> = [];
  const altitudeM: Array<number | null> = [];
  const distanceM: Array<number | null> = [];
  const lat: Array<number | null> = [];
  const lon: Array<number | null> = [];
  const formPowerW: Array<number | null> = [];

  let dist = 0;
  for (let i = 0; i <= lengthSec; i += 1) {
    const sample = syntheticSampleForSecond(i);
    if (i > 0) {
      dist += sample.speed;
    }
    elapsedSec.push(i);
    powerW.push(sample.power);
    heartRateBpm.push(sample.hr);
    speedMps.push(sample.speed);
    cadenceSpm.push(180);
    altitudeM.push(10 + i * 0.1);
    distanceM.push(Math.round(dist * 10) / 10);
    lat.push(52.37 + i * 0.00001);
    lon.push(4.89 + i * 0.00001);
    formPowerW.push(65);
  }

  return {
    elapsedSec,
    powerW,
    heartRateBpm,
    speedMps,
    cadenceSpm,
    altitudeM,
    distanceM,
    lat,
    lon,
    formPowerW,
  };
};

describe("validateTrimRange", () => {
  it("accepts a valid range keeping at least 10 seconds", () => {
    const result = validateTrimRange({ startSec: 60, endSec: 300 }, 360);
    expect(result).toEqual({ ok: true, startSec: 60, endSec: 300 });
  });

  it("accepts exact minimum duration of 10 seconds", () => {
    const result = validateTrimRange({ startSec: 10, endSec: 10 + MIN_TRIM_DURATION_SEC }, 100);
    expect(result.ok).toBe(true);
  });

  it("rejects negative startSec, reversed bounds, out-of-bounds endSec, and short trims", () => {
    expect(validateTrimRange({ startSec: -1, endSec: 50 }, 100).ok).toBe(false);
    expect(validateTrimRange({ startSec: 50, endSec: 50 }, 100).ok).toBe(false);
    expect(validateTrimRange({ startSec: 60, endSec: 40 }, 100).ok).toBe(false);
    expect(validateTrimRange({ startSec: 0, endSec: 101 }, 100).ok).toBe(false);
    expect(validateTrimRange({ startSec: 10, endSec: 19 }, 100).ok).toBe(false);
    expect(validateTrimRange({ startSec: 10.5, endSec: 50 }, 100).ok).toBe(false);
  });
});

describe("trimRunSamples", () => {
  it("slices columns non-destructively and recomputes trimmed metrics and load", () => {
    const original = makeSyntheticColumns(360);
    const originalElapsedLen = original.elapsedSec.length;
    const originalFirstPower = original.powerW[0];

    const fullMetrics = summarizeRunColumns(original, { durationSec: 360, cpWatts: 300 });
    const trimmed = trimRunSamples(original, { startSec: 60, endSec: 300 }, 300);

    // Original columns untouched
    expect(original.elapsedSec.length).toBe(originalElapsedLen);
    expect(original.powerW[0]).toBe(originalFirstPower);

    // Trimmed columns rebased to 0
    expect(trimmed.columns.elapsedSec[0]).toBe(0);
    expect(trimmed.columns.elapsedSec[trimmed.columns.elapsedSec.length - 1]).toBe(240);
    expect(trimmed.columns.distanceM[0]).toBe(0);
    expect(trimmed.columns.formPowerW?.length).toBe(trimmed.columns.elapsedSec.length);

    // Summary metrics reflect only the 300W / 160bpm / 4.0 m/s main block
    expect(trimmed.durationSec).toBe(240);
    expect(trimmed.distanceM).toBe(960);
    expect(trimmed.averagePowerW).toBe(300);
    expect(trimmed.maxPowerW).toBe(300);
    expect(trimmed.averageHeartRateBpm).toBe(160);
    expect(trimmed.maxHeartRateBpm).toBe(160);
    expect(trimmed.averageSpeedMps).toBe(4);
    expect(trimmed.averageCadenceSpm).toBe(180);
    expect(trimmed.elevationGainM).toBe(24);
    expect(trimmed.signature64.paceSecPerKm.length).toBe(64);
    expect(trimmed.signature64.heartRateBpm.length).toBe(64);
    expect(trimmed.bestPowers.length).toBeGreaterThan(0);

    // Trimmed load is smaller than full run load
    expect(trimmed.load).toBeGreaterThan(0);
    expect(trimmed.load).toBeLessThan(fullMetrics.load);
  });

  it("handles empty columns and missing sensor channels without NaN", () => {
    const empty: RunTrimSampleColumns = {
      elapsedSec: [],
      powerW: [],
      heartRateBpm: [],
      speedMps: [],
      cadenceSpm: [],
      altitudeM: [],
      distanceM: [],
      lat: [],
      lon: [],
    };
    const sliced = sliceSampleColumns(empty, { startSec: 0, endSec: 20 });
    const metrics = summarizeRunColumns(sliced, { durationSec: 20 });
    expect(metrics.durationSec).toBe(20);
    expect(metrics.distanceM).toBe(0);
    expect(metrics.averagePowerW).toBeNull();
    expect(metrics.averageHeartRateBpm).toBeNull();
    expect(metrics.elevationGainM).toBeNull();
    expect(Number.isFinite(metrics.load)).toBe(true);
  });
});
