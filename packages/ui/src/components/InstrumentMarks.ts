/**
 * Plain view functions for the instrument marks of the prepare, plan and
 * settings pages: the proportional breakdown bar of a route, the hairline
 * range bar of a prediction, and the side view of a shoe. The classes come
 * from `reedRhythmStyle` in `../styles.ts`.
 */
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { breakdownSegments, type BreakdownShare } from "../geometry/breakdown.ts";
import { type RangeBarInput, rangeBarGeometry } from "../geometry/rangeBar.ts";

/** A div element of a view. */
type Div<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** An SVG element of a view. */
type Svg<M> = Html.SvgElement<M, never, SVGSVGElement, "svg">;

/** The colours of the segments of a breakdown, largest share first. */
const SEGMENT_COLORS: ReadonlyArray<string> = [
  palette.deepOlive,
  palette.olive,
  palette.wheat,
  palette.heather,
  palette.ochre,
  palette.deepHeather,
];

/** The colour of the part of a route that the breakdown does not cover. */
const UNKNOWN_COLOR = "#EFECE6";

/** The colour of a segment of `rank`, or the unknown colour for rank `-1`. */
const segmentColor = (rank: number): string =>
  rank < 0 ? UNKNOWN_COLOR : (SEGMENT_COLORS[rank % SEGMENT_COLORS.length] ?? UNKNOWN_COLOR);

/** A share as a whole percent. */
const pctText = (pct: number): string => `${Math.round(pct)}%`;

/**
 * A proportional breakdown bar with its legend, such as the waytypes or the
 * surfaces of a route. The width of a segment is its share of the route.
 * A route without data shows an empty well and the text `No data`.
 */
export const breakdownBar = <M>(
  h: Html.H<M>,
  title: string,
  shares: ReadonlyArray<BreakdownShare>,
): Div<M> => {
  const segments = breakdownSegments(shares);
  const known = Arr.some(segments, (segment) => segment.rank >= 0);
  const summary = !known
    ? `${title}: no data`
    : `${title}: ${Arr.join(
        Arr.map(segments, (segment) => `${segment.label} ${pctText(segment.width)}`),
        ", ",
      )}`;
  return h.div
    .class("rr-breakdown")
    .attr("data-breakdown", title)
    .children(
      h.div.class("rr-breakdown-title").children(title),
      h.div
        .class("rr-breakdown-bar")
        .attrs({ role: "img", "aria-label": summary })
        .children(
          Arr.map(segments, (segment) =>
            h.span.key(`${segment.rank}-${segment.label}`).style({
              width: `${segment.width}%`,
              background: segmentColor(segment.rank),
            }),
          ),
        ),
      !known
        ? h.div.class("rr-legend", "rr-none").children("No data")
        : h.div
            .class("rr-legend")
            .children(
              Arr.map(segments, (segment) =>
                h.span
                  .key(`${segment.rank}-${segment.label}`)
                  .children(
                    h.i.class("rr-swatch").style({ background: segmentColor(segment.rank) }),
                    `${segment.label} ${pctText(segment.width)}`,
                  ),
              ),
            ),
    );
};

/** The size of a range bar, in pixels. CSS scales it to the column. */
const RANGE_BAR = { width: 320, height: 26, band: 8 };

/**
 * A hairline range bar: a thin scale, an olive band for the likely range,
 * and an ink needle for the goal. `label` is the accessible name.
 */
export const rangeBar = <M>(h: Html.H<M>, input: RangeBarInput, label: string): Svg<M> => {
  const geometry = rangeBarGeometry(input, RANGE_BAR.width);
  const middle = RANGE_BAR.height / 2;
  return h.svg
    .class("rr-range-bar")
    .attrs({
      viewBox: `0 0 ${RANGE_BAR.width} ${RANGE_BAR.height}`,
      width: String(RANGE_BAR.width),
      height: String(RANGE_BAR.height),
      role: "img",
      "aria-label": label,
      "data-goal-in-range": String(geometry.goalInRange),
    })
    .children(
      h.line.attrs({
        x1: "0",
        x2: String(RANGE_BAR.width),
        y1: String(middle),
        y2: String(middle),
        stroke: palette.line,
        "stroke-width": "1",
      }),
      h.rect.attrs({
        x: String(geometry.bandX),
        y: String(middle - RANGE_BAR.band / 2),
        width: String(geometry.bandWidth),
        height: String(RANGE_BAR.band),
        rx: "2",
        fill: palette.olive,
        "fill-opacity": "0.32",
        "data-band": "",
      }),
      geometry.goalX === null
        ? null
        : h.line.attrs({
            x1: String(geometry.goalX),
            x2: String(geometry.goalX),
            y1: "2",
            y2: String(RANGE_BAR.height - 2),
            stroke: palette.ink,
            "stroke-width": "1.5",
            "stroke-linecap": "round",
            "data-goal": "",
          }),
    );
};

/** The outline of a running shoe in side view, on a 48 by 24 grid. */
const SHOE_UPPER =
  "M3 19c0-3 3-5 7-6l5-6c1-1.2 2.6-1.4 3.8-.4l4.4 3.6c2.6 2 7 2.6 11.8 3.2 5.4.7 9 2.6 9 5.6v1H3z";

/** The sole of the shoe. */
const SHOE_SOLE =
  "M2.5 20h43a.5.5 0 0 1 .5.5v.5a2 2 0 0 1-2 2H4.5a2 2 0 0 1-2-2v-.5a.5.5 0 0 1 .5-.5z";

/** The laces of the shoe. */
const SHOE_LACES = ["M16.5 9.5l3 2", "M19 7.5l3 2"];

/**
 * A stylized shoe in side view: an olive upper on a deep olive sole for a
 * shoe in use, and pale line colours for a retired shoe.
 */
export const shoeGlyph = <M>(h: Html.H<M>, retired: boolean, width = 48): Svg<M> =>
  h.svg
    .class("rr-shoe-glyph")
    .attrs({
      viewBox: "0 0 48 24",
      width: String(width),
      height: String(width / 2),
      "aria-hidden": "true",
      "data-retired": String(retired),
    })
    .children(
      h.path.attrs({ d: SHOE_UPPER, fill: retired ? palette.line : palette.olive }),
      h.path.attrs({ d: SHOE_SOLE, fill: retired ? "#CDBFA8" : palette.deepOlive }),
      Arr.map(SHOE_LACES, (d) =>
        h.path.key(d).attrs({
          d,
          stroke: palette.paper,
          "stroke-width": "1.2",
          "stroke-linecap": "round",
          fill: "none",
        }),
      ),
    );
