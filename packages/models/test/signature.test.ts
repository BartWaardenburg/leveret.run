import { describe, expect, it } from "@effect/vitest";
import {
  computeRunSignature,
  SIGNATURE_MODEL_VERSION,
  SIGNATURE_POINT_COUNT,
} from "../src/Signature.ts";

const assertFiniteOrNull = (value: number | null | undefined): void => {
  if (value !== null && value !== undefined) {
    expect(Number.isFinite(value)).toBe(true);
  }
};

describe("run signature downsampling", () => {
  it("downsamples 1 Hz pace and heart rate into exactly 64 points", () => {
    const totalSeconds = 3200;
    const pace = Array.from({ length: totalSeconds }, (_, i) => (i < 1600 ? 300 : 270));
    const hr = Array.from({ length: totalSeconds }, (_, i) => (i < 1600 ? 145 : 165));

    const signature = computeRunSignature({ paceSecondsPerKm: pace, heartRateBpm: hr });
    expect(signature.modelVersion).toBe(SIGNATURE_MODEL_VERSION);
    expect(signature.pointCount).toBe(SIGNATURE_POINT_COUNT);
    expect(signature.points.length).toBe(64);
    expect(signature.points[0]?.paceSecondsPerKm).toBeCloseTo(300, 8);
    expect(signature.points[0]?.heartRateBpm).toBeCloseTo(145, 8);
    expect(signature.points[63]?.paceSecondsPerKm).toBeCloseTo(270, 8);
    expect(signature.points[63]?.heartRateBpm).toBeCloseTo(165, 8);
  });

  it("handles gaps and invalid samples without producing NaN", () => {
    const pace: Array<number | null> = Array.from({ length: 128 }, () => 290);
    pace[0] = Number.NaN;
    pace[4] = null;
    pace[5] = null;

    const hr: Array<number | null> = Array.from({ length: 128 }, () => 150);
    hr[4] = null;
    hr[5] = null;

    const signature = computeRunSignature({ paceSecondsPerKm: pace, heartRateBpm: hr });
    expect(signature.points.length).toBe(64);
    expect(signature.points[0]?.paceSecondsPerKm).toBeCloseTo(290, 8);
    expect(signature.points[2]?.paceSecondsPerKm).toBeNull();
    expect(signature.points[2]?.heartRateBpm).toBeNull();

    for (let i = 0; i < signature.points.length; i += 1) {
      assertFiniteOrNull(signature.points[i]?.paceSecondsPerKm);
      assertFiniteOrNull(signature.points[i]?.heartRateBpm);
    }
  });

  it("returns 64 points for empty and short (< 64s) runs", () => {
    const empty = computeRunSignature({ paceSecondsPerKm: [], heartRateBpm: [] });
    expect(empty.points.length).toBe(64);
    for (let i = 0; i < empty.points.length; i += 1) {
      expect(empty.points[i]?.paceSecondsPerKm).toBeNull();
      expect(empty.points[i]?.heartRateBpm).toBeNull();
    }

    const shortRun = computeRunSignature({
      paceSecondsPerKm: [300, 280],
      heartRateBpm: [140, 160],
    });
    expect(shortRun.points.length).toBe(64);
    expect(shortRun.points[0]?.paceSecondsPerKm).toBe(300);
    expect(shortRun.points[63]?.paceSecondsPerKm).toBe(280);
    expect(shortRun.points[63]?.heartRateBpm).toBe(160);
  });
});
