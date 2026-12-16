/**
 * The Leveret hare mark from `design/logo-final/`. The full mark draws the
 * hare with three arcs. Below 40 px the small cut drops the outer arc, as
 * DESIGN.md asks.
 */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import type { Svg } from "./icons.ts";

interface MarkStroke {
  readonly d: string;
  readonly stroke: string;
  readonly width: string;
  readonly round: boolean;
}

/** The strokes of `leveret-mark.svg`, on a 64 by 64 grid. */
const FULL_MARK: ReadonlyArray<MarkStroke> = [
  {
    d: "M47.02 52.57A15.02 15.02 0 0 0 16.98 52.57",
    stroke: "#37422A",
    width: "6.8",
    round: false,
  },
  {
    d: "M53.35 52.57A21.35 21.35 0 0 0 40.68 33.06",
    stroke: "#6E7A4C",
    width: "3.8",
    round: false,
  },
  { d: "M40.68 33.06L16.85 22.45", stroke: "#6E7A4C", width: "3.8", round: true },
  {
    d: "M58.17 52.57A26.17 26.17 0 0 0 52.05 35.74",
    stroke: "#A9B187",
    width: "3.8",
    round: false,
  },
  { d: "M52.05 35.74L33.24 13.33", stroke: "#A9B187", width: "3.8", round: true },
];

/** The strokes of `leveret-mark-small.svg`, on a 32 by 32 grid. */
const SMALL_MARK: ReadonlyArray<MarkStroke> = [
  { d: "M24.11 25.87A8.11 8.11 0 0 0 7.89 25.87", stroke: "#37422A", width: "4.48", round: false },
  {
    d: "M28.98 25.87A12.98 12.98 0 0 0 24.34 15.93",
    stroke: "#6E7A4C",
    width: "3.67",
    round: false,
  },
  { d: "M24.34 15.93L14.86 7.97", stroke: "#6E7A4C", width: "3.67", round: true },
];

/** The smallest size in pixels that shows the full mark. */
const FULL_MARK_MIN_SIZE = 40;

/** The hare mark at `size` pixels: the full mark from 40 px, the small cut below. */
export const leveretMark = <M>(h: Html.H<M>, size: number): Svg<M> => {
  const full = size >= FULL_MARK_MIN_SIZE;
  const grid = full ? "64" : "32";
  return h.svg
    .attrs({
      viewBox: `0 0 ${grid} ${grid}`,
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
      "data-mark": full ? "full" : "small",
    })
    .style({ flex: "none" })
    .children(
      Arr.map(full ? FULL_MARK : SMALL_MARK, (part) =>
        h.path.key(part.d).attrs({
          d: part.d,
          stroke: part.stroke,
          "stroke-width": part.width,
          "stroke-linecap": part.round ? "round" : undefined,
        }),
      ),
    );
};
