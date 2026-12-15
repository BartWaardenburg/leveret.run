import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  defaultSignatureFrame,
  runSignature,
  SIGNATURE_LENGTH,
} from "../src/geometry/runSignature.ts";
import { badNumbers } from "./finite.ts";

const full = Arr.replicate(1, SIGNATURE_LENGTH);

describe("runSignature", () => {
  it("draws 64 pace bars above the line and 64 heart-rate bars below it", () => {
    const geometry = runSignature({ pace: full, heartRate: full });
    expect(geometry.baseline).toBe(24);
    expect(geometry.pace).toHaveLength(SIGNATURE_LENGTH);
    expect(geometry.heartRate).toHaveLength(SIGNATURE_LENGTH);
    expect(geometry.pace[0]).toStrictEqual({ index: 0, x: 0, y: 0, width: 3, height: 23 });
    expect(geometry.heartRate[0]).toStrictEqual({ index: 0, x: 0, y: 25, width: 3, height: 23 });
    expect(geometry.pace[63]?.x).toBe(252);
  });

  it("keeps every pace bar above the line and every heart-rate bar below it", () => {
    const values = Arr.makeBy(SIGNATURE_LENGTH, (index) => index / 63);
    const geometry = runSignature({ pace: values, heartRate: values });
    for (const bar of geometry.pace) {
      expect(bar.y + bar.height).toBe(geometry.baseline - defaultSignatureFrame.lineGap);
    }
    for (const bar of geometry.heartRate) {
      expect(bar.y).toBe(geometry.baseline + defaultSignatureFrame.lineGap);
    }
  });

  it("draws no bar for a missing, NaN or infinite value", () => {
    const geometry = runSignature({
      pace: [null, Number.NaN, Number.POSITIVE_INFINITY, 0.5],
      heartRate: [Number.NEGATIVE_INFINITY],
    });
    expect(Arr.map(geometry.pace, (bar) => bar.index)).toStrictEqual([3]);
    expect(geometry.heartRate).toStrictEqual([]);
  });

  it("clamps values outside 0 to 1", () => {
    const geometry = runSignature({ pace: [-3, 7], heartRate: [] });
    expect(Arr.map(geometry.pace, (bar) => bar.height)).toStrictEqual([0, 23]);
  });

  it("ignores values after the 64th", () => {
    const geometry = runSignature({ pace: Arr.replicate(0.5, 100), heartRate: [] });
    expect(geometry.pace).toHaveLength(SIGNATURE_LENGTH);
  });

  it("gives no bar for empty input and all-null input", () => {
    expect(runSignature({ pace: [], heartRate: [] }).pace).toStrictEqual([]);
    const allNull = Arr.replicate(null, SIGNATURE_LENGTH);
    expect(runSignature({ pace: allNull, heartRate: allNull }).heartRate).toStrictEqual([]);
  });

  it("gives equal bars for a flat signature", () => {
    const geometry = runSignature({ pace: Arr.replicate(0.25, 64), heartRate: [] });
    expect(new Set(Arr.map(geometry.pace, (bar) => bar.height)).size).toBe(1);
  });

  it("emits no NaN for a broken frame", () => {
    const geometry = runSignature(
      { pace: [0.5], heartRate: [0.5] },
      { width: Number.NaN, height: -10, barGap: Number.POSITIVE_INFINITY, lineGap: 1e9 },
    );
    expect(badNumbers(geometry)).toStrictEqual([]);
    expect(geometry.width).toBe(0);
    expect(geometry.pace[0]?.height).toBe(0);
  });
});
