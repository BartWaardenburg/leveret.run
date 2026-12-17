/**
 * The proportional bar of a route breakdown, such as the waytypes or the
 * surfaces of a route. Each share becomes a segment whose width is its
 * share of the bar. A share that is negative or not finite counts as zero,
 * and a total under 100 % leaves an unknown remainder at the end.
 */
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { coordinate, size } from "./number.ts";

/** One labelled share of a breakdown, in percent. */
export interface BreakdownShare {
  readonly label: string;
  readonly pct: number;
}

/** One segment of the bar: the position and width in percent of the bar. */
export interface BreakdownSegment {
  readonly label: string;
  readonly x: number;
  readonly width: number;
  /** The rank of the share, largest first, or `-1` for the unknown remainder. */
  readonly rank: number;
}

/** The label of the part of a route that the breakdown does not cover. */
export const UNKNOWN_LABEL = "Unknown";

/** A cleaned share with its index in the input. */
interface RankedShare {
  readonly label: string;
  readonly pct: number;
  readonly index: number;
}

/** The smallest remainder that the bar shows, in percent. */
const MIN_REMAINDER_PCT = 0.5;

/**
 * The segments of a breakdown bar, largest share first. A total above
 * 100 % scales down to 100 %, so the bar never overflows.
 */
export const breakdownSegments = (
  shares: ReadonlyArray<BreakdownShare>,
): ReadonlyArray<BreakdownSegment> => {
  const cleaned = Arr.sort(
    Arr.filter(
      Arr.map(shares, (share, index) => ({ label: share.label, pct: size(share.pct), index })),
      (share) => share.pct > 0,
    ),
    Order.combine(
      Order.mapInput(Order.flip(Order.Number), (share: RankedShare) => share.pct),
      Order.mapInput(Order.Number, (share: RankedShare) => share.index),
    ),
  );
  const total = Arr.reduce(cleaned, 0, (sum, share) => sum + share.pct);
  const scale = total > 100 ? 100 / total : 1;
  const segments: Array<BreakdownSegment> = [];
  let x = 0;
  for (const [rank, share] of cleaned.entries()) {
    const width = share.pct * scale;
    segments.push({ label: share.label, x: coordinate(x), width: coordinate(width), rank });
    x += width;
  }
  const remainder = 100 - x;
  if (remainder >= MIN_REMAINDER_PCT) {
    segments.push({
      label: UNKNOWN_LABEL,
      x: coordinate(x),
      width: coordinate(remainder),
      rank: -1,
    });
  }
  return segments;
};
