/**
 * The geometry of the run signature (DESIGN.md): 64 olive bars for pace above
 * a line and 64 heather bars for heart rate below it.
 *
 * The input is the signature of a run: two series of 64 values from 0 to 1,
 * where 1 is the fastest pace or the highest heart rate of the run. A value
 * outside `[0, 1]` is clamped. A missing value draws no bar. Values after
 * the 64th are ignored.
 */
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import { clamp, coordinate, finiteOrNull, size } from "./number.ts";

/** The number of bars of a signature. */
export const SIGNATURE_LENGTH = 64;

/** The signature of a run, as normalised values from 0 to 1. */
export interface RunSignatureInput {
  readonly pace: ReadonlyArray<number | null>;
  readonly heartRate: ReadonlyArray<number | null>;
}

/** The box of the signature and the space between the bars and around the line. */
export interface RunSignatureFrame {
  readonly width: number;
  readonly height: number;
  /** The space between two bars, in the units of `width`. */
  readonly barGap: number;
  /** The space between the line and the bars on each side of it. */
  readonly lineGap: number;
}

/** One bar of the signature. `index` is the position of the value in the signature. */
export interface SignatureBar {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The bars of a signature and the y position of the line between them. */
export interface RunSignatureGeometry {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
  readonly pace: ReadonlyArray<SignatureBar>;
  readonly heartRate: ReadonlyArray<SignatureBar>;
}

/** The default frame: the size of the signature in a list row. */
export const defaultSignatureFrame: RunSignatureFrame = {
  width: 256,
  height: 48,
  barGap: 1,
  lineGap: 1,
};

interface Layout {
  readonly slot: number;
  readonly barWidth: number;
  readonly baseline: number;
  readonly lineGap: number;
  readonly reach: number;
}

const bars = (
  values: ReadonlyArray<number | null>,
  side: "above" | "below",
  layout: Layout,
): ReadonlyArray<SignatureBar> =>
  Arr.filterMap(Arr.range(0, SIGNATURE_LENGTH - 1), (index) => {
    const value = finiteOrNull(values[index]);
    if (value === null) {
      return Result.failVoid;
    }
    const height = coordinate(clamp(value, 0, 1) * layout.reach);
    const y =
      side === "above"
        ? layout.baseline - layout.lineGap - height
        : layout.baseline + layout.lineGap;
    return Result.succeed({
      index,
      x: coordinate(index * layout.slot),
      y: coordinate(y),
      width: coordinate(layout.barWidth),
      height,
    });
  });

/** The bars of a run signature in a frame. */
export const runSignature = (
  input: RunSignatureInput,
  frame: RunSignatureFrame = defaultSignatureFrame,
): RunSignatureGeometry => {
  const width = size(frame.width);
  const height = size(frame.height);
  const slot = width / SIGNATURE_LENGTH;
  const baseline = height / 2;
  const lineGap = Math.min(size(frame.lineGap), baseline);
  const layout: Layout = {
    slot,
    barWidth: Math.max(0, slot - size(frame.barGap)),
    baseline,
    lineGap,
    reach: baseline - lineGap,
  };
  return {
    width: coordinate(width),
    height: coordinate(height),
    baseline: coordinate(baseline),
    pace: bars(input.pace, "above", layout),
    heartRate: bars(input.heartRate, "below", layout),
  };
};
