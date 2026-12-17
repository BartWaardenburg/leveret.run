import { describe, expect, it } from "@effect/vitest";
import {
  BACKTEST_MODEL_VERSION,
  compareCriticalPowerSeries,
  CRITICAL_POWER_MODEL_VERSION,
  FITNESS_MODEL_VERSION,
  LOAD_MODEL_VERSION,
  POWER_CURVE_MODEL_VERSION,
  SIGNATURE_MODEL_VERSION,
} from "../src/index.ts";

describe("critical power backtest comparison", () => {
  it("computes paired deltas, median and max absolute errors, and percent deltas", () => {
    const leveret = [
      { date: "2026-05-03", cpWatts: 306 },
      { date: "2026-05-01", cpWatts: 295 },
      { date: "2026-05-02", cpWatts: 300 },
      { date: "2026-05-04", cpWatts: 310 },
    ];
    const reference = [
      { date: "2026-05-01", cpWatts: 300 },
      { date: "2026-05-02", cpWatts: 290 },
      { date: "2026-05-03", cpWatts: 300 },
      { date: "2026-05-05", cpWatts: 305 },
    ];

    const result = compareCriticalPowerSeries(leveret, reference);
    expect(result.modelVersion).toBe(BACKTEST_MODEL_VERSION);
    expect(result.pairedCount).toBe(3);
    expect([result.pairs[0]?.date, result.pairs[1]?.date, result.pairs[2]?.date]).toEqual([
      "2026-05-01",
      "2026-05-02",
      "2026-05-03",
    ]);

    expect(result.pairs[0]?.deltaWatts).toBe(-5);
    expect(result.pairs[0]?.deltaPct).toBeCloseTo((-5 / 300) * 100, 8);
    expect(result.pairs[1]?.deltaWatts).toBe(10);
    expect(result.pairs[2]?.deltaWatts).toBe(6);

    // Absolute errors in watts: [5, 6, 10] -> median 6, max 10
    expect(result.medianAbsoluteErrorWatts).toBe(6);
    expect(result.maxAbsoluteErrorWatts).toBe(10);
    // Absolute errors in pct: [5/300*100=1.6667%, 6/300*100=2%, 10/290*100=3.4483%]
    expect(result.medianAbsoluteErrorPct).toBeCloseTo(2, 8);
    expect(result.maxAbsoluteErrorPct).toBeCloseTo((10 / 290) * 100, 8);
  });

  it("computes the average of middle values for even-length medians", () => {
    const result = compareCriticalPowerSeries(
      [
        { date: "2026-05-01", cpWatts: 302 },
        { date: "2026-05-02", cpWatts: 306 },
      ],
      [
        { date: "2026-05-01", cpWatts: 300 },
        { date: "2026-05-02", cpWatts: 300 },
      ],
    );
    expect(result.pairedCount).toBe(2);
    expect(result.medianAbsoluteErrorWatts).toBe(4);
    expect(result.maxAbsoluteErrorWatts).toBe(6);
  });

  it("handles empty or disjoint series cleanly", () => {
    const result = compareCriticalPowerSeries(
      [{ date: "2026-05-01", cpWatts: 300 }],
      [{ date: "2026-05-02", cpWatts: 300 }],
    );
    expect(result.pairedCount).toBe(0);
    expect(result.pairs).toEqual([]);
    expect(result.medianAbsoluteErrorWatts).toBeNull();
    expect(result.maxAbsoluteErrorWatts).toBeNull();
    expect(result.medianAbsoluteErrorPct).toBeNull();
    expect(result.maxAbsoluteErrorPct).toBeNull();
  });

  it("re-exports all model versions from the package root", () => {
    expect(POWER_CURVE_MODEL_VERSION).toBe("power-curve-v2");
    expect(CRITICAL_POWER_MODEL_VERSION).toBe("critical-power-v1");
    expect(LOAD_MODEL_VERSION).toBe("load-v1");
    expect(FITNESS_MODEL_VERSION).toBe("fitness-v1");
    expect(SIGNATURE_MODEL_VERSION).toBe("signature-v1");
    expect(BACKTEST_MODEL_VERSION).toBe("backtest-v1");
  });
});
