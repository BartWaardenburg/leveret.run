import { describe, expect, it } from "@effect/vitest";
import {
  computeAerobicDecoupling,
  computeDecouplingFromHalves,
  computeEfficiency,
  computeRunLoad,
  LOAD_MODEL_VERSION,
} from "../src/Load.ts";

describe("run load, efficiency, and aerobic decoupling", () => {
  it("gives a load of 100 for 3600 seconds at critical power", () => {
    const cpWatts = 300;
    const samples = Array.from({ length: 3600 }, () => cpWatts);
    const result = computeRunLoad(samples, cpWatts);

    expect(result.modelVersion).toBe(LOAD_MODEL_VERSION);
    expect(result.load).toBeCloseTo(100, 10);
    expect(result.intensityRatio).toBeCloseTo(1, 10);
    expect(result.meanPowerWatts).toBeCloseTo(cpWatts, 10);
    expect(result.validSeconds).toBe(3600);
  });

  it("scales quadratically by default and supports custom curve exponents", () => {
    const cpWatts = 300;
    const easyHour = Array.from({ length: 3600 }, () => cpWatts * 0.8);
    expect(computeRunLoad(easyHour, cpWatts).load).toBeCloseTo(64, 10);

    const cpHourCustomExponent = Array.from({ length: 3600 }, () => cpWatts);
    expect(computeRunLoad(cpHourCustomExponent, cpWatts, 2.5).load).toBeCloseTo(100, 10);
  });

  it("matches the ADR 0010 aerobic decoupling oracle (190W/140bpm vs 188W/148bpm -> ~6.4%)", () => {
    const decoupling = computeDecouplingFromHalves(
      { meanPowerWatts: 190, meanHeartRateBpm: 140 },
      { meanPowerWatts: 188, meanHeartRateBpm: 148 },
    );
    expect(decoupling).not.toBeNull();
    expect(decoupling ?? 0).toBeCloseTo(6.4, 1);

    const firstHalfPower = Array.from({ length: 600 }, () => 190);
    const secondHalfPower = Array.from({ length: 600 }, () => 188);
    const firstHalfHr = Array.from({ length: 600 }, () => 140);
    const secondHalfHr = Array.from({ length: 600 }, () => 148);

    const fromSeries = computeAerobicDecoupling(
      [...firstHalfPower, null, ...secondHalfPower],
      [...firstHalfHr, null, ...secondHalfHr],
    );
    expect(fromSeries.modelVersion).toBe(LOAD_MODEL_VERSION);
    expect(fromSeries.pairedSeconds).toBe(1200);
    expect(fromSeries.firstHalfEfficiency).toBeCloseTo(190 / 140, 8);
    expect(fromSeries.secondHalfEfficiency).toBeCloseTo(188 / 148, 8);
    expect(fromSeries.decouplingPct).not.toBeNull();
    expect(fromSeries.decouplingPct ?? 0).toBeCloseTo(6.4, 1);
  });

  it("handles invalid inputs and missing channels without NaN or Infinity", () => {
    expect(computeRunLoad([], 300).load).toBe(0);
    expect(computeRunLoad([300, 300], 0).load).toBe(0);
    expect(computeRunLoad([null, Number.NaN, -10], 300).validSeconds).toBe(0);

    expect(computeEfficiency(200, 0)).toBeNull();
    expect(computeEfficiency(200, -140)).toBeNull();
    expect(computeEfficiency(Number.NaN, 140)).toBeNull();

    const emptyDecoupling = computeAerobicDecoupling([], []);
    expect(emptyDecoupling.decouplingPct).toBeNull();
    expect(emptyDecoupling.overallEfficiency).toBeNull();

    const singlePair = computeAerobicDecoupling([200], [150]);
    expect(singlePair.overallEfficiency).toBeCloseTo(200 / 150, 8);
    expect(singlePair.decouplingPct).toBeNull();
  });
});
