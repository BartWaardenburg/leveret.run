/**
 * The ground of a Personal Stretch: its line on a map, and its elevation
 * profile with the gain, the grade and the lowest and highest altitude.
 */
import type { SavedRoute } from "@leveret/contract/Routes";
import type { PersonalStretch, StretchElevation } from "@leveret/contract/Stretches";
import { decodePolyline, routeShape } from "@leveret/models/Route";
import { type StretchTerrain, stretchTerrain } from "@leveret/models/StretchProfile";
import { palette } from "@leveret/tokens/tokens";
import type { Svg } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type * as HttpClient from "effect/http/HttpClient";
import { Html } from "effect/ui/html";
import { numberText, signedTenths } from "../../format.ts";
import { MapCanvas } from "../../map/MapCanvas.ts";
import { routeMapData } from "../../map/mapData.ts";
import { bandLegend, profilePlot } from "./ElevationStrip.ts";
import { routeMap } from "./RoutesLibrary.ts";

type Ground<M> = Html.Element<M, HttpClient.HttpClient, Html.Events, HTMLDivElement, "div">;

/**
 * The shortest value axis of the profile, in metres. With the span of the
 * altitudes alone, 1 m of noise on a flat stretch looks like a hill.
 */
const MIN_AXIS_M = 10;

/** The grade of a stretch in percent, with a minus sign for a descent. */
export const gradeText = (stretch: PersonalStretch): string =>
  Str.replace(/^\+/u, "")(signedTenths(stretch.avgGradePct));

/** The line of each terrain glyph. */
const TERRAIN_PATHS: Readonly<Record<StretchTerrain, string>> = {
  climb: "M3 15.5 L8 12 L11.5 13 L17 6.5",
  descent: "M3 6.5 L8.5 13 L12 12 L17 15.5",
  flat: "M4 8.5h12M4 12.5h12",
  rolling: "M3 13.5 L6.5 8 L10 13 L13.5 8 L17 13.5",
};

/** The glyph of the terrain of a stretch, with a ground line under a slope. */
export const terrainIcon = <M>(h: Html.H<M>, stretch: PersonalStretch): Svg<M> => {
  const terrain = stretchTerrain(stretch);
  const isFlat = terrain === "flat";
  return h.svg
    .attrs({ viewBox: "0 0 20 20", width: "20", height: "20", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        d: terrain === null ? "" : TERRAIN_PATHS[terrain],
        fill: "none",
        stroke: isFlat ? palette.label : palette.ink,
        "stroke-width": isFlat ? "1.4" : "1.5",
        "stroke-linejoin": "round",
        "stroke-linecap": isFlat ? "butt" : "round",
      }),
      isFlat
        ? null
        : h.path.attrs({
            d: "M3 17.5h14",
            stroke: palette.ink,
            "stroke-width": "1.2",
            opacity: ".45",
          }),
    );
};

/** The live map of the line of a stretch, over its drawing without tiles. */
const lineMap = <M>(h: Html.H<M>, stretch: PersonalStretch, line: string, unit: DistanceUnit) => {
  const points = decodePolyline(line);
  const shape = routeShape(points, stretch.distanceM);
  const { distanceM, name } = stretch;
  return MapCanvas(h, {
    key: `map-${stretch.id}`,
    props: {
      data: routeMapData(points, { distanceM, unit }),
      interactive: "none",
      label: `${name} map`,
      frame: "card",
      distanceUnit: unit,
    },
    slots: { fallback: routeMap(h, { name, polyline: line, distanceM, shape }, unit) },
  });
};

/** The values of the profile in a table with one row. */
const elevationValues = <M>(
  h: Html.H<M>,
  stretch: PersonalStretch,
  { elevationM }: StretchElevation,
) => {
  const columns: ReadonlyArray<readonly [string, string]> = [
    ["Gain m", numberText(stretch.elevationGainM)],
    ["Grade %", gradeText(stretch)],
    ["Low m", numberText(Math.min(...elevationM))],
    ["High m", numberText(Math.max(...elevationM))],
  ];
  return h.table
    .class("rr-prep-ground-values")
    .attr("aria-label", "Elevation values")
    .children(
      h.thead(
        h.tr(Arr.map(columns, ([label]) => h.th.key(label).attr("scope", "col").children(label))),
      ),
      h.tbody(h.tr(Arr.map(columns, ([label, value]) => h.td.key(label).children(value)))),
    );
};

/** The elevation profile with its values, or a dash without a profile. */
const elevationBlock = <M>(h: Html.H<M>, stretch: PersonalStretch, unit: DistanceUnit) => {
  const { elevation } = stretch;
  const isKnown = elevation !== undefined && elevation.elevationM.length > 1;
  return h.section
    .class("rr-prep-ground-elevation")
    .attrs({ "aria-label": "Elevation profile", "data-known": String(isKnown) })
    .children(
      h.div
        .class("rr-builder-strip-head")
        .children(
          h.h3.class("rr-micro").children("Elevation profile"),
          isKnown ? bandLegend(h) : h.span("-"),
        ),
      isKnown ? profilePlot(h, elevation, false, unit, MIN_AXIS_M) : null,
      isKnown ? elevationValues(h, stretch, elevation) : null,
    );
};

/** Tells if the ground of a stretch has more than the dash of an unknown profile. */
export const hasGround = (stretch: PersonalStretch, route: SavedRoute | undefined): boolean =>
  stretch.line !== undefined || stretch.elevation !== undefined || route !== undefined;

/**
 * The ground of a stretch. The map shows the line of the stretch. A stretch
 * without a line shows the saved route that it belongs to.
 */
export const stretchGround = <M>(
  h: Html.H<M>,
  stretch: PersonalStretch,
  route: SavedRoute | undefined,
  unit: DistanceUnit,
): Ground<M> => {
  const { line } = stretch;
  return h.div
    .class("rr-prep-stretch-route")
    .children(
      line === undefined
        ? route === undefined
          ? null
          : h.h3.class("rr-micro").children(`Route: ${route.name}`)
        : h.h3.class("rr-micro").children("Map"),
      line === undefined
        ? route === undefined
          ? null
          : routeMap(h, route, unit)
        : lineMap(h, stretch, line, unit),
      elevationBlock(h, stretch, unit),
    );
};
