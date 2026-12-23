import { describe, expect, it } from "@effect/vitest";
import {
  computeNormalizedEfficiency,
  computeRunHalves,
  computeSteadyEfficiency,
  EFFICIENCY_MODEL_VERSION,
  MIN_STEADY_DURATION_SECONDS,
} from "../src/efficiency.ts";

describe("steady-section aerobic efficiency and decoupling", () => {
  it("returns null when paired valid duration is under 20 minutes", () => {
    const power = Array.from({ length: MIN_STEADY_DURATION_SECONDS - 1 }, () => 220);
    const hr = Array.from({ length: MIN_STEADY_DURATION_SECONDS - 1 }, () => 145);

    expect(computeSteadyEfficiency(power, hr)).toBeNull();
  });

  it("returns null when gaps reduce paired valid seconds below 20 minutes", () => {
    const power: Array<number | null> = Array.from({ length: 1205 }, (_, i) =>
      i < 10 ? null : 220,
    );
    const hr: Array<number | null> = Array.from({ length: 1205 }, () => 145);

    expect(computeSteadyEfficiency(power, hr)).toBeNull();
  });

  it("computes W/bpm efficiency and decoupling % for steady sections >= 20 minutes", () => {
    const firstHalfPower = Array.from({ length: 600 }, () => 190);
    const secondHalfPower = Array.from({ length: 600 }, () => 188);
    const firstHalfHr = Array.from({ length: 600 }, () => 140);
    const secondHalfHr = Array.from({ length: 600 }, () => 148);

    const result = computeSteadyEfficiency(
      [...firstHalfPower, ...secondHalfPower],
      [...firstHalfHr, ...secondHalfHr],
    );

    expect(result).not.toBeNull();
    expect(result?.modelVersion).toBe(EFFICIENCY_MODEL_VERSION);
    expect(result?.pairedSeconds).toBe(1200);
    expect(result?.firstHalfEfficiency).toBeCloseTo(190 / 140, 6);
    expect(result?.secondHalfEfficiency).toBeCloseTo(188 / 148, 6);
    expect(result?.efficiencyWPerBpm).toBeCloseTo(189 / 144, 6);
    expect(result?.decouplingPct).toBeCloseTo(6.4, 1);
  });

  it("filters NaN, negative, and zero HR samples in both steady and normalized efficiency", () => {
    const power: Array<number | null> = [Number.NaN, -5, 240, 260, null];
    const hr: Array<number | null> = [150, 150, 0, 150, 150];

    expect(computeNormalizedEfficiency(power, hr)).toBeCloseTo(260 / 150, 6);
    expect(computeNormalizedEfficiency([null, Number.NaN], [0, -10])).toBeNull();
    expect(computeSteadyEfficiency(power, hr, 0)).toBeNull();
  });
});

describe("computeRunHalves", () => {
  const seconds = Array.from({ length: 1200 }, (_, index) => index);
  const columns = {
    elapsedSec: seconds,
    powerW: Array.from(seconds, () => 200),
    heartRateBpm: Array.from(seconds, (second) => (second < 600 ? 100 : 125)),
  };

  it("splits the whole run in two halves", () => {
    expect(computeRunHalves(columns, null)).toStrictEqual({
      firstHalfWPerBpm: 2,
      secondHalfWPerBpm: 1.6,
      decouplingPct: expect.closeTo(20, 6),
    });
  });

  it("counts only the parts, without their last second", () => {
    expect(computeRunHalves(columns, [{ startSec: 600, endSec: 1200 }])).toStrictEqual({
      firstHalfWPerBpm: 1.6,
      secondHalfWPerBpm: 1.6,
      decouplingPct: 0,
    });
    expect(computeRunHalves(columns, [{ startSec: 600, endSec: 1199 }])).toBe(null);
  });
});
