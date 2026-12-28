/**
 * The Leveret Heath map style: the cartography of the base map and the
 * overlay layers of a route, as one MapLibre style document
 * (docs/architecture/decisions/0007-maps-and-routes.md, DESIGN.md).
 *
 * The web and the phone read the same function. `pnpm tokens:write` writes
 * the phone copy as JSON, so the two clients cannot drift. The source layers
 * and the `kind` values are those of the Protomaps basemap, version 4.
 */
import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "@maplibre/maplibre-gl-style-spec";
import * as Arr from "effect/Array";
import { palette } from "./tokens.ts";

/** The two map themes: the web cards and the phone screens. */
export type MapThemeName = "web" | "phone";

/** The colours of one map theme, as `#RRGGBB` hex values. */
export interface MapTheme {
  /** The ground of the map, warmer than the page ground. */
  readonly ground: string;
  /** Built areas, buildings and sand. */
  readonly built: string;
  /** Parks, woods and grass. */
  readonly green: string;
  readonly water: string;
  /** Road casings, paths and rail. */
  readonly casing: string;
  readonly road: string;
  readonly boundary: string;
  readonly waterLabel: string;
  /** Place and park labels. */
  readonly placeLabel: string;
  readonly roadLabel: string;
}

/**
 * The map colours of the Paper design file: W4-02 and W2-02 for the web,
 * P1-05 for the phone. The phone `built` and `casing` colours have no block
 * in Paper and follow the web colours one step darker.
 */
export const mapThemes: Readonly<Record<MapThemeName, MapTheme>> = {
  web: {
    ground: "#FAF6EE",
    built: "#F3ECDF",
    green: "#E6ECD8",
    water: "#DDE5E8",
    casing: "#E9DFCF",
    road: "#FFFFFF",
    boundary: "#CFC3AE",
    waterLabel: "#7E8C88",
    placeLabel: "#7F8A6B",
    roadLabel: palette.label,
  },
  phone: {
    ground: "#ECE7DA",
    built: "#E6E0D2",
    green: "#D8DEC4",
    water: "#C6D4D6",
    casing: "#DDD5C4",
    road: "#FFFFFF",
    boundary: "#CFC3AE",
    waterLabel: "#7E8C88",
    placeLabel: "#7F8A6B",
    roadLabel: palette.label,
  },
};

/**
 * The tones of a line on the map. The run tones follow the workout steps,
 * and `route` is a saved or a built route.
 */
export type MapRouteTone = "easy" | "in" | "run" | "over" | "under" | "route";

/**
 * The stroke colour of each tone. The SVG route card and the map share this
 * table. The easy grey and the darkened ochre keep a 3:1 contrast on the
 * ground of the map.
 */
export const routeToneColors: Readonly<Record<MapRouteTone, string>> = {
  easy: "#8C8273",
  in: palette.olive,
  run: palette.olive,
  over: palette.deepHeather,
  under: "#8A6C30",
  route: palette.deepOlive,
};

/** The attribution text of the OpenStreetMap data in the base map. */
export const MAP_ATTRIBUTION = "© OpenStreetMap contributors";

/** The page that the attribution links to. */
export const MAP_ATTRIBUTION_URL = "https://www.openstreetmap.org/copyright";

/** The font stacks of the glyph files that the map labels use. */
export const MAP_FONTS = {
  regular: "Noto Sans Regular",
  italic: "Noto Sans Italic",
  medium: "Noto Sans Medium",
} as const;

/** The glyph ranges that the API serves for each font stack. */
export const MAP_GLYPH_RANGES: ReadonlyArray<string> = ["0-255", "256-511", "8192-8447"];

/** The id of the vector source of the base map. */
export const MAP_BASE_SOURCE = "leveret";

/** The id of the GeoJSON source of the route lines. */
export const MAP_ROUTE_SOURCE = "leveret-route";

/** The id of the GeoJSON source of the start, finish and kilometre marks. */
export const MAP_MARKS_SOURCE = "leveret-marks";

/** The highest zoom of the tile archive. */
export const MAP_MAX_TILE_ZOOM = 15;

/** The Protomaps `landuse` kinds that render as woods in the route pack. */
export const MAP_WOODS_KINDS: ReadonlyArray<string> = ["forest", "wood"];

/** The Protomaps `landuse` kinds that render as open green land in the route pack. */
export const MAP_OPEN_GREEN_KINDS: ReadonlyArray<string> = [
  "national_park",
  "park",
  "cemetery",
  "protected_area",
  "nature_reserve",
  "golf_course",
  "scrub",
  "grassland",
  "grass",
  "allotments",
  "village_green",
  "playground",
];

/** The Protomaps `landuse` kinds that render as green in the base map style. */
export const MAP_GREEN_KINDS: ReadonlyArray<string> = [
  "national_park",
  "park",
  "cemetery",
  "protected_area",
  "nature_reserve",
  "forest",
  "golf_course",
  "wood",
  "scrub",
  "grassland",
  "grass",
  "allotments",
  "village_green",
  "playground",
];

/** The inputs of `leveretMapStyle`. */
export interface MapStyleOptions {
  readonly theme: MapThemeName;
  /** The tile URL template with `{z}`, `{x}` and `{y}`, or `null` without tiles. */
  readonly tiles: string | null;
  /** The glyph URL template with `{fontstack}` and `{range}`, or `null` without labels. */
  readonly glyphs: string | null;
}

type Stops = ReadonlyArray<readonly [zoom: number, pixels: number]>;

/** The line widths of the base map, as (zoom, pixels) stops. */
const WIDTHS = {
  water: [
    [9, 0.5],
    [14, 2],
    [18, 8],
  ],
  path: [
    [12, 0.4],
    [14, 1],
    [16, 2],
    [18, 5],
  ],
  minor: [
    [12, 0.5],
    [14, 2],
    [16, 6],
    [18, 14],
  ],
  major: [
    [8, 0.6],
    [12, 1.6],
    [14, 3.5],
    [16, 8],
    [18, 18],
  ],
  highway: [
    [6, 0.6],
    [10, 1.4],
    [14, 4.5],
    [16, 10],
    [18, 22],
  ],
} as const satisfies Readonly<Record<string, Stops>>;

/** A road casing is the fill plus this width at each stop, in pixels. */
const CASING_EXTRA = 2.5;

const width = (stops: Stops, extra = 0): ExpressionSpecification => [
  "interpolate",
  ["exponential", 1.6],
  ["zoom"],
  ...Arr.flatMap(stops, ([zoom, pixels]) => [zoom, pixels + extra]),
];

const kindIn = (kinds: ReadonlyArray<string>): ExpressionSpecification => [
  "in",
  ["get", "kind"],
  ["literal", Arr.fromIterable(kinds)],
];

const roundLine = { "line-cap": "round", "line-join": "round" } as const;

const halo = (color: string) => ({ "text-halo-color": color, "text-halo-width": 1.2 }) as const;

const emptyCollection: SourceSpecification = {
  type: "geojson",
  data: { type: "FeatureCollection", features: [] },
};

/** The base map layers under the route: fills and lines, without labels. */
const baseLayers = (theme: MapTheme): Array<LayerSpecification> => {
  const roads = (id: string, kind: string, minzoom: number, stops: Stops, casing: boolean) =>
    ({
      id,
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "roads",
      minzoom,
      filter: ["==", ["get", "kind"], kind],
      layout: roundLine,
      paint: {
        "line-color": casing ? theme.casing : theme.road,
        "line-width": width(stops, casing ? CASING_EXTRA : 0),
      },
    }) satisfies LayerSpecification;
  return [
    { id: "background", type: "background", paint: { "background-color": theme.ground } },
    {
      id: "landcover",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "landcover",
      maxzoom: 10,
      paint: {
        "fill-color": [
          "match",
          ["get", "kind"],
          "urban_area",
          theme.built,
          ["forest", "grassland", "scrub"],
          theme.green,
          theme.ground,
        ],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 1, 10, 0],
      },
    },
    {
      id: "landuse_built",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "landuse",
      filter: kindIn([
        "industrial",
        "hospital",
        "school",
        "university",
        "college",
        "pedestrian",
        "aerodrome",
        "beach",
        "sand",
      ]),
      paint: { "fill-color": theme.built },
    },
    {
      id: "landuse_green",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "landuse",
      filter: kindIn(MAP_GREEN_KINDS),
      paint: { "fill-color": theme.green },
    },
    {
      id: "water",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "water",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": theme.water },
    },
    {
      id: "water_line",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "water",
      minzoom: 9,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round" },
      paint: { "line-color": theme.water, "line-width": width(WIDTHS.water) },
    },
    {
      id: "buildings",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "buildings",
      minzoom: 14,
      paint: {
        "fill-color": theme.built,
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0, 15, 0.8],
      },
    },
    {
      id: "boundaries",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "boundaries",
      paint: { "line-color": theme.boundary, "line-width": 0.7, "line-dasharray": [2, 1] },
    },
    {
      id: "roads_rail",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "roads",
      minzoom: 11,
      filter: ["==", ["get", "kind"], "rail"],
      paint: { "line-color": theme.casing, "line-width": 0.8, "line-dasharray": [3, 2] },
    },
    {
      id: "roads_path",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "roads",
      minzoom: 12,
      filter: ["all", kindIn(["path", "other"]), ["!=", ["get", "kind_detail"], "pier"]],
      layout: roundLine,
      paint: { "line-color": theme.casing, "line-width": width(WIDTHS.path) },
    },
    roads("roads_minor_casing", "minor_road", 12, WIDTHS.minor, true),
    roads("roads_major_casing", "major_road", 8, WIDTHS.major, true),
    roads("roads_highway_casing", "highway", 6, WIDTHS.highway, true),
    roads("roads_minor", "minor_road", 12, WIDTHS.minor, false),
    roads("roads_major", "major_road", 8, WIDTHS.major, false),
    roads("roads_highway", "highway", 6, WIDTHS.highway, false),
  ];
};

/** The label layers of the base map. They need the glyph files. */
const labelLayers = (theme: MapTheme): Array<LayerSpecification> => [
  {
    id: "water_line_label",
    type: "symbol",
    source: MAP_BASE_SOURCE,
    "source-layer": "water",
    minzoom: 13,
    filter: ["==", ["geometry-type"], "LineString"],
    layout: {
      "symbol-placement": "line",
      "text-field": ["get", "name"],
      "text-font": [MAP_FONTS.italic],
      "text-size": 11,
      "text-letter-spacing": 0.1,
    },
    paint: { "text-color": theme.waterLabel, ...halo(theme.ground) },
  },
  {
    id: "water_label",
    type: "symbol",
    source: MAP_BASE_SOURCE,
    "source-layer": "water",
    minzoom: 10,
    filter: ["all", ["==", ["geometry-type"], "Point"], kindIn(["lake", "water"])],
    layout: {
      "text-field": ["get", "name"],
      "text-font": [MAP_FONTS.italic],
      "text-size": 11,
      "text-max-width": 8,
    },
    paint: { "text-color": theme.waterLabel, ...halo(theme.ground) },
  },
  {
    id: "roads_label",
    type: "symbol",
    source: MAP_BASE_SOURCE,
    "source-layer": "roads",
    minzoom: 14,
    filter: kindIn(["minor_road", "major_road", "highway"]),
    layout: {
      "symbol-placement": "line",
      "text-field": ["get", "name"],
      "text-font": [MAP_FONTS.regular],
      "text-size": 11,
    },
    paint: { "text-color": theme.roadLabel, ...halo(theme.road) },
  },
  {
    id: "green_label",
    type: "symbol",
    source: MAP_BASE_SOURCE,
    "source-layer": "pois",
    minzoom: 12,
    filter: kindIn(["park", "forest", "garden", "nature_reserve"]),
    layout: {
      "text-field": ["get", "name"],
      "text-font": [MAP_FONTS.medium],
      "text-size": 11,
      "text-transform": "uppercase",
      "text-letter-spacing": 0.08,
      "text-max-width": 8,
    },
    paint: { "text-color": theme.placeLabel, ...halo(theme.ground) },
  },
  {
    id: "places_label",
    type: "symbol",
    source: MAP_BASE_SOURCE,
    "source-layer": "places",
    filter: kindIn(["locality", "neighbourhood"]),
    layout: {
      "text-field": ["get", "name"],
      "text-font": [MAP_FONTS.medium],
      "text-size": ["interpolate", ["linear"], ["zoom"], 8, 11, 14, 12],
      "text-transform": "uppercase",
      "text-letter-spacing": 0.08,
      "text-max-width": 8,
      "symbol-sort-key": ["get", "min_zoom"],
    },
    paint: { "text-color": theme.placeLabel, ...halo(theme.ground) },
  },
];

/**
 * The overlay layers: the route lines and the marks. A `highlight` line is
 * the deep heather edge with a paper core of the SVG route card. A work step
 * under its target is a dashed ochre line.
 */
const overlayLayers = (): Array<LayerSpecification> => [
  {
    id: "route_highlight",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "highlight"],
    layout: roundLine,
    paint: { "line-color": palette.deepHeather, "line-width": 11 },
  },
  {
    id: "route_highlight_core",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "highlight"],
    layout: roundLine,
    paint: { "line-color": palette.paper, "line-width": 6 },
  },
  {
    id: "route_casing",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "line"],
    layout: roundLine,
    paint: { "line-color": palette.surface, "line-width": 7.5 },
  },
  {
    id: "route_line",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["all", ["==", ["get", "role"], "line"], ["!=", ["get", "tone"], "under"]],
    layout: roundLine,
    paint: {
      "line-color": [
        "match",
        ["get", "tone"],
        "easy",
        routeToneColors.easy,
        ["in", "run"],
        routeToneColors.in,
        "over",
        routeToneColors.over,
        routeToneColors.route,
      ],
      "line-width": ["match", ["get", "tone"], "easy", 3, 3.6],
    },
  },
  {
    id: "route_line_under",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["all", ["==", ["get", "role"], "line"], ["==", ["get", "tone"], "under"]],
    layout: { "line-join": "round" },
    paint: {
      "line-color": routeToneColors.under,
      "line-width": 3.6,
      "line-dasharray": [2, 1.5],
    },
  },
  {
    id: "route_selected",
    type: "line",
    source: MAP_ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "selected"],
    layout: { "line-cap": "round" },
    paint: { "line-color": palette.deepHeather, "line-width": 4.5 },
  },
  {
    id: "marks_km",
    type: "circle",
    source: MAP_MARKS_SOURCE,
    filter: ["==", ["get", "kind"], "km"],
    paint: {
      "circle-radius": 2.6,
      "circle-color": palette.surface,
      "circle-stroke-color": palette.ink,
      "circle-stroke-width": 1,
    },
  },
  {
    id: "marks_finish",
    type: "circle",
    source: MAP_MARKS_SOURCE,
    filter: ["==", ["get", "kind"], "finish"],
    paint: {
      "circle-radius": 4.5,
      "circle-color": palette.surface,
      "circle-stroke-color": palette.ink,
      "circle-stroke-width": 1.6,
    },
  },
  {
    id: "marks_start",
    type: "circle",
    source: MAP_MARKS_SOURCE,
    filter: ["==", ["get", "kind"], "start"],
    paint: {
      "circle-radius": 5,
      "circle-color": palette.olive,
      "circle-stroke-color": palette.surface,
      "circle-stroke-width": 2,
    },
  },
];

/**
 * The Leveret Heath style at one of three levels:
 *
 * - without `tiles`: the two GeoJSON sources and the overlay layers only,
 *   so the client makes zero tile requests;
 * - with `tiles` and without `glyphs`: the base map without labels;
 * - with both: the base map with labels.
 */
export const leveretMapStyle = (options: MapStyleOptions): StyleSpecification => {
  const theme = mapThemes[options.theme];
  const overlay: Record<string, SourceSpecification> = {
    [MAP_ROUTE_SOURCE]: emptyCollection,
    [MAP_MARKS_SOURCE]: emptyCollection,
  };
  if (options.tiles === null) {
    return { version: 8, name: "Leveret Heath", sources: overlay, layers: overlayLayers() };
  }
  const sources: Record<string, SourceSpecification> = {
    [MAP_BASE_SOURCE]: {
      type: "vector",
      tiles: [options.tiles],
      minzoom: 0,
      maxzoom: MAP_MAX_TILE_ZOOM,
      attribution: MAP_ATTRIBUTION,
    },
    ...overlay,
  };
  const layers = [
    ...baseLayers(theme),
    ...(options.glyphs === null ? [] : labelLayers(theme)),
    ...overlayLayers(),
  ];
  return options.glyphs === null
    ? { version: 8, name: "Leveret Heath", sources, layers }
    : { version: 8, name: "Leveret Heath", glyphs: options.glyphs, sources, layers };
};
