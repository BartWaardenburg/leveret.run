/**
 * The hairline range bar of a prediction: a scale, a band for the likely
 * range of the value, and a needle for the goal. All positions are in
 * pixels inside the width of the bar.
 */
import { clamp, coordinate, finiteOrNull } from "./number.ts";

/** The values of a range bar, in the unit of the prediction (such as seconds). */
export interface RangeBarInput {
  /** The low end of the scale. */
  readonly min: number;
  /** The high end of the scale. */
  readonly max: number;
  /** The low end of the likely range. */
  readonly low: number;
  /** The high end of the likely range. */
  readonly high: number;
  /** The goal, or `null` without a goal. */
  readonly goal: number | null;
}

/** The pixel positions of a range bar. */
export interface RangeBarGeometry {
  readonly bandX: number;
  readonly bandWidth: number;
  /** The x of the goal needle, or `null` without a goal. */
  readonly goalX: number | null;
  /** `true` when the goal is inside the likely range. */
  readonly goalInRange: boolean;
}

/**
 * The positions of the band and the needle on a bar of `width` pixels. A
 * value outside the scale sits on the nearest end. A reversed range swaps
 * its ends. A scale without length puts everything at the start.
 */
export const rangeBarGeometry = (input: RangeBarInput, width: number): RangeBarGeometry => {
  const span = input.max - input.min;
  const at = (value: number): number =>
    span > 0 && Number.isFinite(span) ? clamp(((value - input.min) / span) * width, 0, width) : 0;
  const low = Math.min(input.low, input.high);
  const high = Math.max(input.low, input.high);
  const bandX = at(low);
  const goal = finiteOrNull(input.goal);
  return {
    bandX: coordinate(bandX),
    bandWidth: coordinate(at(high) - bandX),
    goalX: goal === null ? null : coordinate(at(goal)),
    goalInRange: goal !== null && goal >= low && goal <= high,
  };
};
