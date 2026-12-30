/** The layers of the route over the base map: the lines and the direction chevrons. */
import type { ExpressionSpecification, LayerSpecification } from "@maplibre/maplibre-gl-style-spec";
import { MAP_CHEVRON_IMAGE } from "./mapChevron.ts";
import {
  MAP_ROUTE_WIDTHS,
  type MapThemeName,
  mapRouteThemes,
  routeToneColors,
} from "./mapTheme.ts";

/** The id of the GeoJSON source of the route lines. */
export const MAP_ROUTE_SOURCE = "leveret-route";

/** The layout of a line with round ends and corners. */
export const roundLine = { "line-cap": "round", "line-join": "round" } as const;

/**
 * The route layers: the lines and the direction chevrons. A
 * `highlight` line is the two-part line of a selected range. A work step
 * under its target is a dashed line. The property `color` of a line feature
 * wins over the colour of its tone, so a client can colour a run by another
 * value without a new style.
 */
export const routeLayers = (name: MapThemeName): Array<LayerSpecification> => {
  const theme = mapRouteThemes[name];
  const tones = routeToneColors[name];
  const isRole = (role: string): ExpressionSpecification => ["==", ["get", "role"], role];
  const line = (
    id: string,
    role: string,
    color: string,
    pixels: number,
    opacity = 1,
  ): LayerSpecification => ({
    id,
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: isRole(role),
    layout: roundLine,
    paint: { "line-color": color, "line-opacity": opacity, "line-width": pixels },
  });
  return [
    line("route_highlight", "highlight", theme.selectedEdge, MAP_ROUTE_WIDTHS.selectedEdge),
    line("route_highlight_core", "highlight", theme.selectedCore, MAP_ROUTE_WIDTHS.selectedCore),
    line(
      name === "dark" ? "route_glow" : "route_edge",
      "line",
      theme.outline.color,
      MAP_ROUTE_WIDTHS.outline[name],
      theme.outline.opacity,
    ),
    line("route_casing", "line", theme.casing, MAP_ROUTE_WIDTHS.casing),
    {
      id: "route_line",
      type: "line",
      source: MAP_ROUTE_SOURCE,
      filter: ["all", isRole("line"), ["!=", ["get", "tone"], "under"]],
      layout: roundLine,
      paint: {
        "line-color": [
          "coalesce",
          ["get", "color"],
          [
            "match",
            ["get", "tone"],
            "easy",
            tones.easy,
            ["in", "run"],
            tones.in,
            "over",
            tones.over,
            tones.route,
          ],
        ],
        "line-width": [
          "match",
          ["get", "tone"],
          "easy",
          MAP_ROUTE_WIDTHS.easy,
          MAP_ROUTE_WIDTHS.line,
        ],
      },
    },
    {
      id: "route_line_under",
      type: "line",
      source: MAP_ROUTE_SOURCE,
      filter: ["all", isRole("line"), ["==", ["get", "tone"], "under"]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": ["coalesce", ["get", "color"], tones.under],
        "line-width": MAP_ROUTE_WIDTHS.line,
        "line-dasharray": [2, 1.5],
      },
    },
    line("route_selected", "selected", theme.selectedEdge, MAP_ROUTE_WIDTHS.line),
    {
      id: "route_chevrons",
      type: "symbol",
      source: MAP_ROUTE_SOURCE,
      minzoom: 12,
      filter: isRole("line"),
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 96,
        "icon-image": MAP_CHEVRON_IMAGE,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
      },
      paint: { "icon-color": theme.chevron },
    },
  ];
};
