/**
 * The Leveret hare mark from `design/logo-final/`. Each cut draws three filled
 * tracks: the inner arch and two outer tracks that leave the bend as the hare
 * ears. Below 40 px the mark uses the small cut, and below 20 px the micro
 * cut, as DESIGN.md asks. `design/logo-final/build.cjs` writes the paths.
 */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import type { Svg } from "./icons.ts";

/** One filled track of the mark. */
export interface MarkTrack {
  readonly d: string;
  readonly fill: string;
}

/** The name of a cut, from the largest grid to the smallest. */
export type MarkCut = "full" | "small" | "micro";

/** The grid and the tracks of one cut, from the inner arch to the outer ear track. */
export interface MarkCutShape {
  readonly grid: number;
  readonly tracks: ReadonlyArray<MarkTrack>;
}

/** The colours on a light ground: deep olive, olive and light olive. */
const INNER = "#37422A";
const MIDDLE = "#56633F";
const OUTER = "#6E7A4C";

/** The paths of `leveret-mark.svg`, `leveret-mark-small.svg` and `leveret-mark-16.svg`. */
export const MARK_CUTS: Readonly<Record<MarkCut, MarkCutShape>> = {
  full: {
    grid: 64,
    tracks: [
      {
        d: "M42.73 58.07A19.27 19.27 0 0 0 4.19 58.07L14.59 58.07A8.86 8.86 0 0 1 32.32 58.07Z",
        fill: INNER,
      },
      {
        d: "M52.36 58.07A28.91 28.91 0 0 0 35.22 31.67L6.61 18.93A3.28 3.28 0 0 0 3.94 24.92L32.55 37.65A22.35 22.35 0 0 1 45.81 58.07Z",
        fill: MIDDLE,
      },
      {
        d: "M62 58.07A38.54 38.54 0 0 0 52.98 33.3L31 7.1A3.28 3.28 0 0 0 25.98 11.31L47.96 37.51A31.99 31.99 0 0 1 55.45 58.07Z",
        fill: OUTER,
      },
    ],
  },
  small: {
    grid: 24,
    tracks: [
      { d: "M14 24A7 7 0 0 0 0 24L4 24A3 3 0 0 1 10 24Z", fill: INNER },
      {
        d: "M19 24A12 12 0 0 0 11.88 13.04L2.46 8.84A1.75 1.75 0 0 0 1.04 12.04L10.46 16.23A8.5 8.5 0 0 1 15.5 24Z",
        fill: MIDDLE,
      },
      {
        d: "M24 24A17 17 0 0 0 20.02 13.07L9.58 0.63A1.75 1.75 0 0 0 6.9 2.87L17.34 15.32A13.5 13.5 0 0 1 20.5 24Z",
        fill: OUTER,
      },
    ],
  },
  micro: {
    grid: 16,
    tracks: [
      { d: "M9 16A4 4 0 0 0 1 16L4 16A1 1 0 0 1 6 16Z", fill: INNER },
      {
        d: "M12.5 16A7.5 7.5 0 0 0 8.05 9.15L1.41 6.19A1 1 0 0 0 0.59 8.02L7.24 10.98A5.5 5.5 0 0 1 10.5 16Z",
        fill: MIDDLE,
      },
      {
        d: "M16 16A11 11 0 0 0 13.43 8.93L6.23 0.36A1 1 0 0 0 4.7 1.64L11.89 10.21A9 9 0 0 1 14 16Z",
        fill: OUTER,
      },
    ],
  },
};

/** The cut for a mark of `size` pixels: full from 40 px, small from 20 px, micro below. */
export const markCutFor = (size: number): MarkCut =>
  size >= 40 ? "full" : size >= 20 ? "small" : "micro";

/** The hare mark at `size` pixels, in the cut for that size. */
export const leveretMark = <M>(h: Html.H<M>, size: number): Svg<M> => {
  const cut = markCutFor(size);
  const { grid, tracks } = MARK_CUTS[cut];
  return h.svg
    .attrs({
      viewBox: `0 0 ${grid} ${grid}`,
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
      "data-mark": cut,
    })
    .style({ flex: "none" })
    .children(
      Arr.map(tracks, (track) => h.path.key(track.d).attrs({ d: track.d, fill: track.fill })),
    );
};
