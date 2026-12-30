/** The route card of a run review: the map, the legend of its tones, the totals and the elevation. */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import { decodePolyline } from "@leveret/models/Route";
import {
  elevationChart,
  PLANNED_ROUTE,
  ROUTE_TONE_COLORS,
  routeMap,
} from "@leveret/ui/components/RouteMapView";
import {
  elevationProfile,
  type RouteFrame,
  routeGeometry,
  routePart,
  type RouteTone,
} from "@leveret/ui/geometry/route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type * as HttpClient from "effect/http/HttpClient";
import type { Html } from "effect/ui/html";
import { finite, numberText } from "../../format.ts";
import { MapCanvas } from "../../map/MapCanvas.ts";
import { runMapData } from "../../map/mapData.ts";
import type { RangeSummary } from "../../rangeInspector.ts";
import { distanceNumber, distanceText } from "../../units.ts";
import { cardHeading } from "../../view.ts";
import { stepAt } from "./steps.ts";
import { targetSide } from "./stepsTable.ts";

/** The frame of the route map, in pixels (Paper: 916 by 268). CSS scales it to the column. */
const MAP_FRAME: RouteFrame = { width: 916, height: 268, padding: 24 };

/** The plot of the elevation profile, in pixels (Paper: 324 by 40 in a 360 by 72 chart). */
const ELEVATION_FRAME: RouteFrame = { width: 324, height: 40, padding: 0 };

/** The tone of the route in a step: a work step by its side of the target, else easy. */
const stepTone = (step: RunStepResult | undefined): RouteTone => {
  if (step === undefined || step.kind !== "work") {
    return "easy";
  }
  const side = targetSide(step);
  return side === "none" ? "run" : side;
};

/** The tone of the route at each sample. A run without steps is one olive line. */
const sampleTones = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): ReadonlyArray<RouteTone> =>
  Arr.map(detail.columns.elapsedSec, (second) =>
    steps.length === 0 ? "run" : stepTone(stepAt(steps, second)),
  );

/** The legend of the route map (Paper names): one line per tone that the route uses. */
const ROUTE_LEGEND: ReadonlyArray<readonly [RouteTone, string]> = [
  ["easy", "Warm-up and easy"],
  ["in", "In target"],
  ["over", "Over target"],
  ["under", "Under target"],
  ["run", "Work"],
];

const routeLegend = <M>(h: Html.H<M>, tones: ReadonlyArray<RouteTone>, planned: boolean) =>
  h.div
    .class("rr-legend")
    .attrs({ role: "group", "aria-label": "Route legend" })
    .children(
      Arr.flatMap(ROUTE_LEGEND, ([tone, name]) =>
        Arr.contains(tones, tone)
          ? [
              h.span.key(tone).children(
                h.span
                  .class("rr-swatch-line")
                  .attrs({
                    "aria-hidden": "true",
                    "data-dashed": tone === "under" ? "true" : "false",
                  })
                  .style({ color: ROUTE_TONE_COLORS[tone] }),
                name,
              ),
            ]
          : [],
      ),
      planned
        ? h.span
            .key("planned")
            .children(
              h.span
                .class("rr-swatch-line")
                .attrs({ "aria-hidden": "true", "data-dashed": "false" })
                .style({ color: PLANNED_ROUTE.color }),
              "Planned",
            )
        : null,
    );

/** One stat of the side of the route card: the micro label, the value and its unit. */
const routeStat = <M>(h: Html.H<M>, label: string, value: string, unit: string) =>
  h.div.children(h.dt(label), h.dd(h.b(value), value === "-" ? null : h.small(` ${unit}`)));

/** The line after the route heading, such as `10.42 km, +24 m`. */
const routeLine = (distanceM: number | null, gainM: number | null, unit: DistanceUnit): string =>
  Arr.join(
    Arr.filter(
      [
        distanceM === null ? "" : distanceText(distanceM, unit),
        gainM === null ? "" : `+${numberText(gainM)} m`,
      ],
      (part) => part !== "",
    ),
    ", ",
  );

/**
 * The side of the route card: the distance, the elevation gain and the
 * elevation profile. Beside the map, the profile has the `Elevation` micro
 * label of the Paper review. Without a map, the card heading names it.
 */
const routeSide = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  profile: ReturnType<typeof elevationProfile>,
  beside: "map" | "alone",
  unit: DistanceUnit,
) =>
  h.div
    .class("rr-rv-route-side")
    .children(
      h.dl
        .class("rr-rv-route-stats")
        .children(
          routeStat(h, "Distance", distanceNumber(detail.run.distanceM, unit), unit),
          routeStat(h, "Elevation gain", numberText(finite(detail.run.elevationGainM)), "m"),
        ),
      profile === null
        ? null
        : h.div
            .class("rr-rv-elevation")
            .children(
              beside === "map"
                ? h.span
                    .class("rr-rv-micro")
                    .attrs({ "data-elevation-label": "", "aria-hidden": "true" })
                    .children("Elevation")
                : null,
              elevationChart(h, profile, ELEVATION_FRAME, finite(detail.run.elevationGainM)),
            ),
    );

/** The head of the route card: the heading, the distance and gain line, and the legend. */
const routeHead = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  geometry: ReturnType<typeof routeGeometry>,
  unit: DistanceUnit,
) => {
  const line = routeLine(finite(detail.run.distanceM), finite(detail.run.elevationGainM), unit);
  return h.div.class("rr-rv-card-head").children(
    h.div
      .class("rr-rv-route-title")
      .children(
        cardHeading(h, geometry === null ? "Elevation" : "Route"),
        line === "" ? null : h.span.class("rr-rv-micro").children(line),
      ),
    geometry === null
      ? null
      : routeLegend(
          h,
          Arr.map(geometry.segments, (segment) => segment.tone),
          geometry.planned !== null,
        ),
  );
};

/**
 * The route card: the GPS trace in the tones of the workout steps beside
 * the distance, the elevation gain and the elevation profile. A run without
 * GPS, such as an indoor run, shows only the elevation, or no card when it
 * has no altitude either.
 */
export const routeCard = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  summary: RangeSummary | null,
  unit: DistanceUnit,
): Html.Element<M, HttpClient.HttpClient, Html.Events, HTMLElement, "section"> | null => {
  const tones = sampleTones(detail, steps);
  const route = detail.planned?.route;
  const trace = {
    ...detail.columns,
    planned: route === undefined ? [] : decodePolyline(route.polyline),
  };
  const geometry = routeGeometry(trace, tones, MAP_FRAME, unit);
  const profile = elevationProfile(
    detail.columns.distanceM,
    detail.columns.altitudeM,
    ELEVATION_FRAME,
    unit,
  );
  if (geometry === null && profile === null) {
    return null;
  }
  const side = routeSide(h, detail, profile, geometry === null ? "alone" : "map", unit);
  const distance = `Route: ${distanceText(detail.run.distanceM, unit)}`;
  return h.section
    .class("rr-card", "rr-rv-route")
    .attr("data-card", geometry === null ? "elevation" : "route")
    .children(
      routeHead(h, detail, geometry, unit),
      geometry === null
        ? side
        : h.div.class("rr-rv-route-body").children(
            h.div.class("rr-rv-route-map").children(
              MapCanvas(h, {
                key: `map-${detail.run.id}`,
                props: {
                  data: runMapData(trace, tones, summary, unit),
                  distanceUnit: unit,
                  interactive: "view",
                  label: distance,
                  frame: "review",
                },
                slots: {
                  fallback: routeMap(
                    h,
                    geometry,
                    MAP_FRAME,
                    distance,
                    summary === null ? null : routePart(trace, MAP_FRAME, summary.from, summary.to),
                  ),
                },
              }),
            ),
            side,
          ),
    );
};
