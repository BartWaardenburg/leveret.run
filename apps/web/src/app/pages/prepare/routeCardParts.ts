/** The parts of a route card: the ground and the start of its map, its shape, its facts and its surfaces. */
import type { RouteBreakdownEntry, RouteShape } from "@leveret/contract/Routes";
import { palette } from "@leveret/tokens/tokens";
import type { RoutePoint } from "@leveret/ui/geometry/route";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

/** The frame of the route map of a card, in pixels. CSS scales it to the card. */
export const MAP_FRAME = { width: 408, height: 112, padding: 16 };

/** The space between two lines of the map grid, in pixels. */
const GRID_STEP = 20;

/** The colour of the map grid lines on the paper ground. */
const GRID_COLOR = "#EFE7DA";

/** The grid lines of the map, every `GRID_STEP` pixels across and down. */
export const mapGrid = <M>(h: Html.H<M>): ReadonlyArray<View.Content<M>> => [
  ...Arr.map(Arr.range(1, Math.floor(MAP_FRAME.width / GRID_STEP)), (step) =>
    h.line.key(`x${step}`).attrs({
      x1: String(step * GRID_STEP),
      x2: String(step * GRID_STEP),
      y1: "0",
      y2: String(MAP_FRAME.height),
      stroke: GRID_COLOR,
      "stroke-width": "0.6",
    }),
  ),
  ...Arr.map(Arr.range(1, Math.floor(MAP_FRAME.height / GRID_STEP)), (step) =>
    h.line.key(`y${step}`).attrs({
      x1: "0",
      x2: String(MAP_FRAME.width),
      y1: String(step * GRID_STEP),
      y2: String(step * GRID_STEP),
      stroke: GRID_COLOR,
      "stroke-width": "0.6",
    }),
  ),
];

/** The start mark of a route: a white ring, an ink ring and an olive dot. */
export const startMark = <M>(h: Html.H<M>, point: RoutePoint): ReadonlyArray<View.Content<M>> => [
  h.circle.key("start-halo").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "6.5",
    fill: "none",
    stroke: palette.surface,
    "stroke-width": "4",
  }),
  h.circle.key("start-ring").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "6.5",
    fill: "none",
    stroke: palette.ink,
    "stroke-width": "1.6",
  }),
  h.circle.key("start-dot").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "3.6",
    fill: palette.olive,
    stroke: palette.surface,
    "stroke-width": "1.5",
  }),
];

/** The shape glyph of a route, 16 px in the muted colour. */
export const shapeGlyph = <M>(h: Html.H<M>, shape: RouteShape): View.Content<M> =>
  h.svg.attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true" }).children(
    ...(shape === "loop"
      ? [
          h.ellipse.key("loop").attrs({
            cx: "8.6",
            cy: "8",
            rx: "5",
            ry: "4",
            fill: "none",
            stroke: palette.muted,
            "stroke-width": "1.5",
          }),
          h.circle.key("start").attrs({ cx: "3.6", cy: "8", r: "1.9", fill: palette.muted }),
        ]
      : shape === "out_and_back"
        ? [
            h.path.key("out").attrs({
              d: "M3 6h9.5M10 3.5 12.5 6 10 8.5M13 10H3.5M6 7.5 3.5 10 6 12.5",
              fill: "none",
              stroke: palette.muted,
              "stroke-width": "1.5",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            }),
          ]
        : [
            h.path.key("line").attrs({
              d: "M3 12.5 13 3.5",
              fill: "none",
              stroke: palette.muted,
              "stroke-width": "1.5",
              "stroke-linecap": "round",
            }),
            h.circle.key("a").attrs({ cx: "3", cy: "12.5", r: "1.9", fill: palette.muted }),
            h.circle.key("b").attrs({ cx: "13", cy: "3.5", r: "1.9", fill: palette.muted }),
          ]),
  );

/** The colour of a surface by its name, as the route cards of the design colour them. */
const SURFACE_COLORS: Readonly<Record<string, string>> = {
  asphalt: palette.muted,
  road: palette.muted,
  paved: palette.muted,
  gravel: palette.ochre,
  trail: palette.olive,
  dirt: palette.olive,
};

/** The colours of the shares of a breakdown in rank order, for a name without a fixed colour. */
const RANK_COLORS: ReadonlyArray<string> = [
  palette.deepOlive,
  palette.olive,
  palette.muted,
  palette.tick,
];

/** The colour of one share of a breakdown: the surface colour of its name, or the rank colour. */
const shareColor = (label: string, rank: number): string =>
  SURFACE_COLORS[Str.toLowerCase(label)] ?? RANK_COLORS[rank % RANK_COLORS.length] ?? palette.tick;

/**
 * One breakdown of a route card: the micro label, a legend with the share
 * of each name, and a 4 px bar of the shares. A route without data shows
 * `No data` in the legend.
 */
export const breakdownRow = <M>(
  h: Html.H<M>,
  title: string,
  shares: ReadonlyArray<RouteBreakdownEntry>,
): View.Content<M> => {
  const known = Arr.filter(shares, (share) => share.pct > 0);
  const summary =
    known.length === 0
      ? `${title}: no data`
      : `${title}: ${Arr.join(
          Arr.map(known, (share) => `${share.label} ${Math.round(share.pct)}%`),
          ", ",
        )}`;
  return h.div
    .class("rr-prep-breakdown")
    .attr("data-breakdown", title)
    .children(
      h.div
        .class("rr-prep-breakdown-head")
        .children(
          h.span.class("rr-micro").children(title),
          known.length === 0
            ? h.span.class("rr-prep-legend").children("No data")
            : h.span
                .class("rr-prep-legend")
                .children(
                  Arr.map(known, (share, rank) =>
                    h.span
                      .key(share.label)
                      .children(
                        h.i.style({ background: shareColor(share.label, rank) }),
                        `${share.label} `,
                        h.b(`${Math.round(share.pct)}%`),
                      ),
                  ),
                ),
        ),
      h.div
        .class("rr-prep-bar")
        .attrs({ role: "img", "aria-label": summary })
        .children(
          Arr.map(known, (share, rank) =>
            h.span.key(share.label).style({
              flexGrow: String(share.pct),
              background: shareColor(share.label, rank),
            }),
          ),
        ),
    );
};

/** One fact of a route card: the micro label, the number with its unit or an empty text, and a muted line. */
export const fact = <M>(
  h: Html.H<M>,
  label: string,
  value: string,
  unit: string,
  detail: string | null,
): View.Content<M> =>
  h.div
    .class("rr-prep-fact")
    .children(
      h.dt.class("rr-micro").children(label),
      h.dd(value, unit === "" ? null : h.small(` ${unit}`)),
      detail === null ? null : h.dd.class("rr-prep-fact-detail").children(detail),
    );
