/**
 * The route card drawings of a run review: the GPS trace in the tones of
 * the workout steps, and the elevation profile over the distance. The
 * geometry comes from `../geometry/route.ts`.
 */
import { fontStack, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import type { ElevationProfile, RouteFrame, RouteGeometry, RouteTone } from "../geometry/route.ts";
import type { Svg } from "./icons.ts";

/**
 * The stroke colour of each tone of the trace. The easy grey and the
 * darkened ochre keep a 3:1 contrast on the paper ground of the map.
 */
export const ROUTE_TONE_COLORS: Readonly<Record<RouteTone, string>> = {
  easy: "#8C8273",
  in: palette.deepOlive,
  over: palette.deepHeather,
  under: "#8A6C30",
  run: palette.olive,
};

/** The stroke width of the trace, in pixels. */
const TRACE_WIDTH = 3.2;

/** The distance under which the finish shares the label of the start, in pixels. */
const SHARED_LABEL_PX = 16;

/** The radius of a kilometre mark, in pixels. */
const KM_MARK_RADIUS = 3;

/**
 * The casing under a highlighted part of the trace: a deep heather edge
 * around a paper core, in pixels. The edge reads at more than 3:1 on the
 * paper ground (WCAG 2.2 AA, 1.4.11), and the core keeps each tone of the
 * trace visible, deep heather included.
 */
export const ROUTE_HIGHLIGHT = {
  edge: palette.deepHeather,
  core: palette.paper,
  ground: palette.paper,
  edgeWidth: 11,
  coreWidth: 6,
} as const;

/**
 * The map of a run: the trace on a paper ground with the start, the finish
 * and the kilometre marks. A work step over its target is deep heather, and
 * under it is a dashed ochre line (DESIGN.md). A `highlight` path, such as
 * the part of a selected time range, gets a deep heather casing under the
 * trace.
 */
export const routeMap = <M>(
  h: Html.H<M>,
  geometry: RouteGeometry,
  frame: RouteFrame,
  label: string,
  highlight: string | null = null,
): Svg<M> =>
  h.svg
    .attrs({
      viewBox: `0 0 ${frame.width} ${frame.height}`,
      width: String(frame.width),
      height: String(frame.height),
      role: "img",
      "aria-label": label,
      "font-family": fontStack("sans"),
      "data-route": "",
    })
    .children(
      h.rect.attrs({
        x: "0",
        y: "0",
        width: String(frame.width),
        height: String(frame.height),
        rx: "10",
        fill: palette.paper,
      }),
      highlight === null
        ? null
        : h.g
            .attrs({
              fill: "none",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "data-highlight": "",
            })
            .children(
              h.path.attrs({
                d: highlight,
                stroke: ROUTE_HIGHLIGHT.edge,
                "stroke-width": String(ROUTE_HIGHLIGHT.edgeWidth),
              }),
              h.path.attrs({
                d: highlight,
                stroke: ROUTE_HIGHLIGHT.core,
                "stroke-width": String(ROUTE_HIGHLIGHT.coreWidth),
              }),
            ),
      h.g.attrs({ fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" }).children(
        Arr.map(geometry.segments, (segment, index) =>
          h.path.key(`segment-${index}`).attrs({
            d: segment.d,
            stroke: ROUTE_TONE_COLORS[segment.tone],
            "stroke-width": String(segment.tone === "easy" ? TRACE_WIDTH - 0.8 : TRACE_WIDTH),
            "stroke-dasharray": segment.tone === "under" ? "5 4" : undefined,
            "data-tone": segment.tone,
          }),
        ),
      ),
      h.g.children(
        Arr.map(geometry.kilometres, (mark) =>
          h.g
            .key(`km-${mark.km}`)
            .attr("data-km", String(mark.km))
            .children(
              h.circle.attrs({
                cx: String(mark.x),
                cy: String(mark.y),
                r: String(KM_MARK_RADIUS),
                fill: palette.surface,
                stroke: palette.ink,
                "stroke-width": "1.4",
              }),
              h.svgText
                .attrs({
                  x: String(mark.x),
                  y: String(mark.y - 7),
                  "text-anchor": "middle",
                  fill: palette.ink,
                  "font-size": "11",
                  "font-weight": "500",
                  "data-km-label": "",
                  stroke: palette.paper,
                  "stroke-width": "3",
                  "paint-order": "stroke",
                })
                .children(String(mark.km)),
            ),
        ),
      ),
      h.circle.attrs({
        cx: String(geometry.finish.x),
        cy: String(geometry.finish.y),
        r: "6",
        fill: palette.surface,
        stroke: palette.ink,
        "stroke-width": "2",
        "data-mark": "finish",
      }),
      h.circle.attrs({
        cx: String(geometry.start.x),
        cy: String(geometry.start.y),
        r: "4.5",
        fill: palette.ink,
        stroke: palette.surface,
        "stroke-width": "2",
        "data-mark": "start",
      }),
      endLabel(h, geometry, frame),
    );

/**
 * The label of the start, or of the start and the finish of a loop, on the
 * side of the map with the most room.
 */
const endLabel = <M>(h: Html.H<M>, geometry: RouteGeometry, frame: RouteFrame) => {
  const loop =
    Math.hypot(geometry.finish.x - geometry.start.x, geometry.finish.y - geometry.start.y) <
    SHARED_LABEL_PX;
  const right = geometry.start.x < frame.width / 2;
  return h.svgText
    .attrs({
      x: String(geometry.start.x + (right ? 12 : -12)),
      y: String(geometry.start.y + 4),
      "text-anchor": right ? "start" : "end",
      fill: palette.ink,
      "font-size": "12",
      "font-weight": "600",
      stroke: palette.paper,
      "stroke-width": "3",
      "paint-order": "stroke",
    })
    .children(loop ? "Start · Finish" : "Start");
};

/** The space for the axis labels of the elevation profile, in pixels. */
const ELEVATION_AXIS: Readonly<Record<"left" | "bottom", number>> = {
  left: 34,
  bottom: 18,
};

/** The elevation profile: the area under the altitude line and the axis labels. */
export const elevationChart = <M>(
  h: Html.H<M>,
  profile: ElevationProfile,
  frame: RouteFrame,
): Svg<M> => {
  const label = (x: number, y: number, anchor: "start" | "end", text: string, key: string) =>
    h.svgText
      .key(key)
      .attrs({
        x: String(x),
        y: String(y),
        "text-anchor": anchor,
        fill: palette.muted,
        "font-size": "10",
      })
      .children(text);
  const plotRight = ELEVATION_AXIS.left + frame.width;
  const plotBottom = frame.height;
  return h.svg
    .attrs({
      viewBox: `0 0 ${plotRight} ${plotBottom + ELEVATION_AXIS.bottom}`,
      width: String(plotRight),
      height: String(plotBottom + ELEVATION_AXIS.bottom),
      role: "img",
      "aria-label": `Elevation: ${profile.minM} to ${profile.maxM} m over ${profile.totalKm} km`,
      "font-family": fontStack("sans"),
      "data-elevation": "",
    })
    .children(
      h.g.attr("transform", `translate(${ELEVATION_AXIS.left} 0)`).children(
        h.line.attrs({
          x1: "0",
          y1: String(plotBottom - frame.padding),
          x2: String(frame.width),
          y2: String(plotBottom - frame.padding),
          stroke: palette.ink,
          "stroke-opacity": "0.12",
          "shape-rendering": "crispEdges",
        }),
        h.path.attrs({ d: profile.area, fill: palette.olive, "fill-opacity": "0.14" }),
        h.path.attrs({
          d: profile.line,
          fill: "none",
          stroke: palette.olive,
          "stroke-width": "1.6",
          "stroke-linejoin": "round",
        }),
      ),
      label(ELEVATION_AXIS.left - 6, frame.padding + 4, "end", `${profile.maxM} m`, "max"),
      label(ELEVATION_AXIS.left - 6, plotBottom - frame.padding, "end", `${profile.minM} m`, "min"),
      label(ELEVATION_AXIS.left, plotBottom + 13, "start", "0", "zero"),
      label(plotRight, plotBottom + 13, "end", `${profile.totalKm} km`, "total"),
    );
};
