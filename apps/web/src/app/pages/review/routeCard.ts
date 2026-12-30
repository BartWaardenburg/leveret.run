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
import type { RouteLens } from "@leveret/tokens/mapTheme";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type * as HttpClient from "effect/http/HttpClient";
import type { Html } from "effect/ui/html";
import { finite, numberText } from "../../format.ts";
import { MapCanvas } from "../../map/MapCanvas.ts";
import type { RunSamples } from "../../map/scrubReadouts.ts";
import { type DockLane, TrackDock } from "../../map/TrackDock.ts";
import { PointerPanel } from "./PointerPanel.ts";
import { ReviewMessage } from "./RangeInspector.ts";
import { lensView } from "./routeLenses.ts";
import { runMapData } from "../../map/mapData.ts";
import type { RangeSummary } from "../../rangeInspector.ts";
import { distanceNumber, distanceText, type PowerDisplay } from "../../units.ts";
import { cardHeading } from "../../view.ts";
import { stepAt } from "./steps.ts";
import { targetSide } from "./stepsTable.ts";

/** The frame of the route map, in pixels (Paper: 880 by 460). CSS scales it to the column. */
const MAP_FRAME: RouteFrame = { width: 880, height: 460, padding: 24 };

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
              h.span
                .key(tone)
                .attr("data-tone", tone)
                .children(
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
  pointer: Html.Element<M, never, Html.Events, HTMLDivElement, "div"> | null,
  profile: ReturnType<typeof elevationProfile>,
  beside: "map" | "alone",
  unit: DistanceUnit,
) =>
  h.div
    .class("rr-rv-route-side")
    .children(
      pointer,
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

/** The lanes of the expanded map that have a value. */
const dockLanes = ({ columns }: RunDetailDocument): ReadonlyArray<DockLane> => {
  const lanes: ReadonlyArray<DockLane> = [
    { kind: "power", values: Arr.map(columns.powerW, finite) },
    { kind: "pace", values: Arr.map(columns.speedMps, finite) },
    { kind: "heartRate", values: Arr.map(columns.heartRateBpm, finite) },
    { kind: "elevation", values: Arr.map(columns.altitudeM, finite) },
  ];
  return Arr.filter(lanes, ({ values }) => Arr.some(values, (value) => value !== null));
};

/** The samples of a run for the readouts of its scrub. */
const runSamples = (
  { columns }: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  unit: DistanceUnit,
  display: PowerDisplay,
): RunSamples => ({
  elapsedSec: columns.elapsedSec,
  distanceM: Arr.map(columns.distanceM, finite),
  speedMps: Arr.map(columns.speedMps, finite),
  powerW: Arr.map(columns.powerW, finite),
  heartRateBpm: Arr.map(columns.heartRateBpm, finite),
  altitudeM: Arr.map(columns.altitudeM, finite),
  steps: Arr.map(steps, ({ endedAtSec, name, startedAtSec }) => ({
    name,
    startSec: startedAtSec,
    endSec: endedAtSec,
  })),
  unit,
  display,
});

/** The message of a map event. The review reads only the chosen lens. */
const mapMessage = (
  event: { readonly _tag: "LensChosen"; readonly lens: RouteLens } | { readonly _tag: string },
): ReviewMessage | undefined =>
  "lens" in event ? ReviewMessage.ChoseLens({ lens: event.lens }) : undefined;

/** What the route card reads from the page: the units, the zones, and the lens that the runner chose. */
interface RouteCardView {
  readonly unit: DistanceUnit;
  readonly display: PowerDisplay;
  readonly zoneBoundariesPct: ReadonlyArray<number>;
  readonly lens: RouteLens | null;
}

/**
 * The route card: the GPS trace in the tones of the workout steps beside
 * the distance, the elevation gain and the elevation profile. A run without
 * GPS, such as an indoor run, shows only the elevation, or no card when it
 * has no altitude either.
 */
export const routeCard = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  summary: RangeSummary | null,
  { display, lens: chosen, unit, zoneBoundariesPct }: RouteCardView,
): Html.Element<
  ReviewMessage,
  HttpClient.HttpClient,
  Html.Events,
  HTMLElement,
  "section"
> | null => {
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
  const scrubKey = detail.run.id;
  const lens = lensView(
    detail,
    steps.length > 0,
    chosen,
    { cpWatts: detail.run.cpWatts ?? null, boundariesPct: zoneBoundariesPct },
    { distance: unit, display },
  );
  const pointer =
    geometry === null
      ? null
      : h.div
          .class("rr-rv-pointer")
          .attr("aria-hidden", "true")
          .onMount(PointerPanel({ scrubKey, samples: runSamples(detail, steps, unit, display) }));
  const side = routeSide(h, detail, pointer, profile, geometry === null ? "alone" : "map", unit);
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
                  data: runMapData(trace, tones, summary, unit, lens.colors),
                  lens: lens.lens,
                  lenses: lens.lenses,
                  legend: lens.legend,
                  controls: { fit: true, expand: true },
                  scrubKey,
                  distanceUnit: unit,
                  interactive: "view",
                  label: distance,
                  frame: "review",
                },
                onEmit: mapMessage,
                slots: {
                  dock: TrackDock(h, {
                    key: "dock",
                    props: {
                      scrubKey,
                      elapsedSec: detail.columns.elapsedSec,
                      lanes: dockLanes(detail),
                    },
                  }),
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
