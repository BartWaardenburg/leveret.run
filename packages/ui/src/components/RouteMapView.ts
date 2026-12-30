/**
 * The route card drawings of a run review: the GPS trace in the tones of
 * the workout steps, and the elevation profile over the distance. The
 * geometry comes from `../geometry/route.ts`.
 */
import { routeToneColors } from "@leveret/tokens/mapTheme";
import { fontStack, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { Html } from "effect/ui/html";
import type { ElevationProfile, RouteFrame, RouteGeometry, RouteTone } from "../geometry/route.ts";
import type { Svg } from "./icons.ts";

/**
 * The stroke colour of each tone of the trace. The map style of
 * `@leveret/tokens/mapStyle` draws the same tones from the light table.
 */
export const ROUTE_TONE_COLORS: Readonly<Record<RouteTone, string>> = routeToneColors.light;

/** The stroke width of the trace, in pixels: an easy part is thinner. */
const TRACE_WIDTH = { easy: 3, step: 3.6 } as const;

/** The width of the white casing under the whole trace, in pixels. */
const CASING_WIDTH = 7.5;

/** The distance under which the finish shares the label of the start, in pixels. */
const SHARED_LABEL_PX = 16;

/** The radius of a kilometre mark, in pixels. */
const KM_MARK_RADIUS = 2.6;

/** The size of the micro text on the map and the profile, in pixels. */
const MICRO_FONT = "11";

/**
 * The casing under a highlighted part of the trace: a deep heather edge
 * around a paper core, in pixels. The edge reads at more than 3:1 on the
 * well of the map (WCAG 2.2 AA, 1.4.11), and the core keeps each tone of
 * the trace visible, deep heather included.
 */
export const ROUTE_HIGHLIGHT = {
  edge: palette.deepHeather,
  core: palette.paper,
  ground: palette.railActive,
  edgeWidth: 11,
  coreWidth: 6,
} as const;

/** The pale line of a planned route, under the trace of the run. */
export const PLANNED_ROUTE = { color: palette.tick, width: 5 } as const;

/** The north arrow in the top right corner of the map: the map is north up. */
const northArrow = <M>(h: Html.H<M>, frame: RouteFrame) =>
  h.g.attrs({ transform: `translate(${frame.width - 24} 22)`, "aria-hidden": "true" }).children(
    h.path.attrs({ d: "M0 -10 L5 4 L0 1 L-5 4 Z", fill: palette.ink }),
    h.svgText
      .attrs({
        x: "0",
        y: "9.6",
        dy: "0.75em",
        "text-anchor": "middle",
        "font-size": MICRO_FONT,
        "font-weight": "600",
        fill: palette.ink,
      })
      .children("N"),
  );

/**
 * The map of a run, as the Paper route card draws it: the trace on the well
 * of the map over a white casing, with the start, the finish and the
 * distance marks. A work step over its target is deep heather, and under
 * it is a dashed ochre line (DESIGN.md). A `highlight` path, such as the
 * part of a selected time range, gets a deep heather casing under the trace.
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
        fill: ROUTE_HIGHLIGHT.ground,
      }),
      geometry.planned === null
        ? null
        : h.path.attrs({
            d: geometry.planned,
            fill: "none",
            stroke: PLANNED_ROUTE.color,
            "stroke-width": String(PLANNED_ROUTE.width),
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "data-planned": "",
          }),
      h.path.attrs({
        d: Arr.join(
          Arr.map(geometry.segments, (segment) => segment.d),
          "",
        ),
        fill: "none",
        stroke: palette.surface,
        "stroke-width": String(CASING_WIDTH),
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "data-casing": "",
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
            "stroke-width": String(segment.tone === "easy" ? TRACE_WIDTH.easy : TRACE_WIDTH.step),
            "stroke-dasharray": segment.tone === "under" ? "5 4" : undefined,
            "data-tone": segment.tone,
          }),
        ),
      ),
      h.g.children(
        Arr.map(geometry.marks, (mark) =>
          h.g
            .key(`distance-${mark.distance}`)
            .attr("data-distance", String(mark.distance))
            .children(
              h.circle.attrs({
                cx: String(mark.x),
                cy: String(mark.y),
                r: String(KM_MARK_RADIUS),
                fill: palette.surface,
                stroke: palette.ink,
                "stroke-width": "1.2",
              }),
              h.svgText
                .attrs({
                  x: String(mark.x),
                  y: String(mark.y - 8),
                  "text-anchor": "middle",
                  fill: palette.muted,
                  "font-size": MICRO_FONT,
                  "font-weight": "600",
                  "letter-spacing": "0.04em",
                  "data-distance-label": "",
                })
                .children(String(mark.distance)),
            ),
        ),
      ),
      h.circle.attrs({
        cx: String(geometry.finish.x),
        cy: String(geometry.finish.y),
        r: "8",
        fill: "none",
        stroke: palette.ink,
        "stroke-width": "1.6",
        "data-mark": "finish",
      }),
      h.circle.attrs({
        cx: String(geometry.start.x),
        cy: String(geometry.start.y),
        r: "4",
        fill: palette.ink,
        stroke: palette.surface,
        "stroke-width": "1.2",
        "data-mark": "start",
      }),
      endLabel(h, geometry, frame),
      northArrow(h, frame),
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
      x: String(geometry.start.x + (right ? 14 : -14)),
      y: String(geometry.start.y + 4),
      "text-anchor": right ? "start" : "end",
      fill: palette.ink,
      "font-size": MICRO_FONT,
      "font-weight": "600",
      "letter-spacing": "0.08em",
    })
    .children(loop ? "START AND FINISH" : "START");
};

/** The plot of the elevation profile inside its drawing, in pixels. */
const ELEVATION_PLOT = { left: 28, top: 12, right: 8, axis: 20 } as const;

/** The steps of the distance axis of the profile, in the distance unit. */
const PROFILE_STEPS = [1, 2, 5, 10, 20, 50, 100];

/** The most intervals on the distance axis of the profile. */
const PROFILE_TICKS = 6;

/**
 * The elevation profile, as the Paper route card draws it: the area under
 * the altitude line on the well, a dotted line at the top of the range, the
 * altitude at the top and the foot, and a tick at each step of the distance.
 * `frame` is the plot; the drawing adds the axes around it. The label names
 * the low, the high and the `gainM` of the run, because the light stroke of
 * the profile is below 3:1 on the card.
 */
export const elevationChart = <M>(
  h: Html.H<M>,
  profile: ElevationProfile,
  frame: RouteFrame,
  gainM: number | null,
): Svg<M> => {
  const width = ELEVATION_PLOT.left + frame.width + ELEVATION_PLOT.right;
  const height = ELEVATION_PLOT.top + frame.height + ELEVATION_PLOT.axis;
  const bottom = ELEVATION_PLOT.top + frame.height;
  const right = ELEVATION_PLOT.left + frame.width;
  const step = Option.getOrElse(
    Arr.findFirst(PROFILE_STEPS, (candidate) => profile.total / candidate <= PROFILE_TICKS),
    () => 100,
  );
  const ticks =
    profile.total > 0 ? Arr.makeBy(Math.floor(profile.total / step) + 1, (i) => i * step) : [0];
  const micro = (x: number, y: number, anchor: "middle" | "end", text: string, key: string) =>
    h.svgText
      .key(key)
      .attrs({
        x: String(x),
        y: String(y),
        "text-anchor": anchor,
        fill: palette.label,
        "font-size": MICRO_FONT,
        "letter-spacing": anchor === "middle" ? "0.06em" : undefined,
      })
      .children(text);
  return h.svg
    .attrs({
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
      height: String(height),
      role: "img",
      "aria-label": `Elevation: ${profile.minM} to ${profile.maxM} m over ${profile.total} ${profile.unit}${
        gainM === null ? "" : `, gain ${Math.round(gainM)} m`
      }`,
      "font-family": fontStack("sans"),
      "data-elevation": "",
    })
    .children(
      h.line.attrs({
        x1: String(ELEVATION_PLOT.left),
        y1: String(bottom),
        x2: String(right),
        y2: String(bottom),
        stroke: palette.border,
      }),
      h.line.attrs({
        x1: String(ELEVATION_PLOT.left),
        y1: String(ELEVATION_PLOT.top),
        x2: String(right),
        y2: String(ELEVATION_PLOT.top),
        stroke: "rgb(31 29 26 / 13%)",
        "stroke-dasharray": "1 3",
      }),
      h.g.attr("transform", `translate(${ELEVATION_PLOT.left} ${ELEVATION_PLOT.top})`).children(
        h.path.attrs({ d: profile.area, fill: palette.well }),
        h.path.attrs({
          d: profile.line,
          fill: "none",
          stroke: palette.tick,
          "stroke-width": "1.4",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      ),
      Arr.map(ticks, (tick, index) => {
        const x =
          ELEVATION_PLOT.left + (profile.total > 0 ? (tick / profile.total) * frame.width : 0);
        return h.g.key(`tick-${tick}`).children(
          h.line.attrs({
            x1: String(x),
            y1: String(bottom),
            x2: String(x),
            y2: String(bottom + 3),
            stroke: palette.tick,
            "stroke-width": "0.75",
          }),
          micro(
            x,
            bottom + 15,
            "middle",
            index === ticks.length - 1 && index > 0
              ? `${tick} ${Str.toUpperCase(profile.unit)}`
              : String(tick),
            "label",
          ),
        );
      }),
      micro(ELEVATION_PLOT.left - 6, ELEVATION_PLOT.top + 3, "end", `${profile.axisMaxM} m`, "max"),
      micro(ELEVATION_PLOT.left - 6, bottom + 3, "end", `${profile.axisMinM} m`, "min"),
    );
};
