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
import * as Option from "effect/Option";
import { MAP_ROUTE_SOURCE, roundLine, routeLayers } from "./mapRouteLayers.ts";
import { type MapTheme, type MapThemeName, mapThemes } from "./mapTheme.ts";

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

/** The highest zoom of the tile archive. */
export const MAP_MAX_TILE_ZOOM = 15;

/** The Protomaps `landuse` kinds that render as woods in the map style and the route pack. */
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

/**
 * The Protomaps `landuse` kinds that render as a park. The areas
 * `national_park`, `protected_area` and `nature_reserve` have no fill: one
 * colour over such an area hides the woods and the heath in it.
 */
export const MAP_PARK_KINDS: ReadonlyArray<string> = [
  "park",
  "grass",
  "cemetery",
  "golf_course",
  "allotments",
  "playground",
  "recreation_ground",
];

/**
 * The Protomaps `landuse` kinds that render as heath. The tiles have no
 * `heath` kind in `landuse`: OpenStreetMap heath is `scrub` or `grassland`.
 */
export const MAP_HEATH_KINDS: ReadonlyArray<string> = ["scrub", "grassland", "meadow"];

/** The Protomaps `landuse` kinds that render as sand. */
export const MAP_SAND_KINDS: ReadonlyArray<string> = ["sand", "beach", "bare_rock"];

/** The Protomaps `landuse` kinds that render as a built area. */
const BUILT_KINDS: ReadonlyArray<string> = [
  "industrial",
  "hospital",
  "school",
  "university",
  "college",
  "pedestrian",
  "aerodrome",
];

/** The `kind_detail` values of a paved path. */
const PAVED_PATHS: ReadonlyArray<string> = [
  "cycleway",
  "footway",
  "pedestrian",
  "sidewalk",
  "crossing",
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
  shore: [
    [11, 0.5],
    [14, 1.2],
  ],
  trail: [
    [12, 0.8],
    [14, 1.5],
    [16, 2],
    [18, 3],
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

/** The widths of a paved path. The light line on the dark ground reads wider, so it is thinner. */
const PAVED_WIDTHS: Readonly<Record<MapThemeName, Stops>> = {
  light: [
    [12, 0.6],
    [14, 1.4],
    [16, 2],
    [18, 5],
  ],
  dark: [
    [12, 0.6],
    [14, 1.2],
    [16, 1.6],
    [18, 5],
  ],
};

/** The width that each casing adds to its line at each stop, in pixels. */
const EXTRA = { road: 2.5, trail: 2.5, paved: 1.8, bridge: 3.5, deck: 1.5 } as const;

/** The base of the width curve: a line grows with the zoom, but slower than the ground. */
const CURVE_BASE = 1.6;

const curve = (
  zooms: ReadonlyArray<number>,
  value: (zoom: number) => number | ExpressionSpecification,
): ExpressionSpecification => [
  "interpolate",
  ["exponential", CURVE_BASE],
  ["zoom"],
  ...Arr.flatMap(zooms, (zoom) => [zoom, value(zoom)]),
];

/** The pixels of a width at one zoom, on the curve that MapLibre draws between two stops. */
const widthAt = (stops: Stops, zoom: number): number => {
  const lower = Arr.findLast(stops, ([stop]) => stop <= zoom);
  const upper = Arr.findFirst(stops, ([stop]) => stop > zoom);
  if (Option.isNone(lower) || Option.isNone(upper)) {
    return Option.match(
      Option.orElse(lower, () => upper),
      {
        onNone: () => 0,
        onSome: ([, pixels]) => pixels,
      },
    );
  }
  const [from, start] = lower.value;
  const [to, end] = upper.value;
  const share = (CURVE_BASE ** (zoom - from) - 1) / (CURVE_BASE ** (to - from) - 1);
  return Math.round((start + share * (end - start)) * 100) / 100;
};

const width = (stops: Stops, extra = 0): ExpressionSpecification =>
  curve(
    Arr.map(stops, ([zoom]) => zoom),
    (zoom) => widthAt(stops, zoom) + extra,
  );

const valueIn = (key: string, values: ReadonlyArray<string>): ExpressionSpecification => [
  "in",
  ["get", key],
  ["literal", Arr.fromIterable(values)],
];

const kindIn = (kinds: ReadonlyArray<string>): ExpressionSpecification => valueIn("kind", kinds);

const kindIs = (kind: string): ExpressionSpecification => ["==", ["get", "kind"], kind];

const detailIs = (detail: string): ExpressionSpecification => [
  "==",
  ["get", "kind_detail"],
  detail,
];

const isTunnel: ExpressionSpecification = ["to-boolean", ["get", "is_tunnel"]];

const isBridge: ExpressionSpecification = ["to-boolean", ["get", "is_bridge"]];

/** The streets that a car shares with walkers have the kind `other` in the tiles. */
const isPavedPath: ExpressionSpecification = [
  "any",
  ["all", kindIs("path"), valueIn("kind_detail", PAVED_PATHS)],
  ["all", kindIs("other"), detailIs("living_street")],
];

/** An unpaved path. A pier is no path to run on. */
const isUnpavedPath: ExpressionSpecification = [
  "all",
  kindIs("path"),
  ["!", valueIn("kind_detail", [...PAVED_PATHS, "pier"])],
];

const halo = (color: string) => ({ "text-halo-color": color, "text-halo-width": 1.4 }) as const;

const emptyCollection: SourceSpecification = {
  type: "geojson",
  data: { type: "FeatureCollection", features: [] },
};

/** The road classes, from the back to the front. */
const ROADS = [
  { id: "roads_minor", kind: "minor_road", minzoom: 12, stops: WIDTHS.minor },
  { id: "roads_major", kind: "major_road", minzoom: 8, stops: WIDTHS.major },
  { id: "roads_highway", kind: "highway", minzoom: 6, stops: WIDTHS.highway },
] as const;

const ROAD_KINDS: ReadonlyArray<string> = Arr.map(ROADS, ({ kind }) => kind);

/** The zooms of the stops of a layer that draws more than one road class. */
const SHARED_ZOOMS = [8, 12, 14, 16, 18];

/** The width of the road class of each feature. A feature of no road class takes `other`. */
const roadWidth = (extra: number, other: (zoom: number) => number | ExpressionSpecification) =>
  curve(SHARED_ZOOMS, (zoom) => [
    "match",
    ["get", "kind"],
    "minor_road",
    widthAt(WIDTHS.minor, zoom) + extra,
    "major_road",
    widthAt(WIDTHS.major, zoom) + extra,
    "highway",
    widthAt(WIDTHS.highway, zoom) + extra,
    other(zoom),
  ]);

/** The base map layers under the route: fills and lines, without labels. */
const baseLayers = (name: MapThemeName): Array<LayerSpecification> => {
  const theme = mapThemes[name];
  const paved = PAVED_WIDTHS[name];
  const landuse = (id: string, kinds: ReadonlyArray<string>, color: string) =>
    ({
      id,
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "landuse",
      filter: kindIn(kinds),
      paint: { "fill-color": color },
    }) satisfies LayerSpecification;
  const roadLine = {
    type: "line",
    source: MAP_BASE_SOURCE,
    "source-layer": "roads",
  } as const;
  const openRoads = (casing: boolean) =>
    Arr.map(
      ROADS,
      ({ id, kind, minzoom, stops }) =>
        ({
          ...roadLine,
          id: casing ? `${id}_casing` : id,
          minzoom,
          filter: ["all", kindIs(kind), ["!", isTunnel]],
          layout: roundLine,
          paint: {
            "line-color": casing
              ? theme.casing
              : kind === "minor_road"
                ? theme.road
                : theme.roadMajor,
            "line-width": width(stops, casing ? EXTRA.road : 0),
          },
        }) satisfies LayerSpecification,
    );
  const isRoadTunnel: ExpressionSpecification = ["all", kindIn(ROAD_KINDS), isTunnel];
  const isRunnableBridge: ExpressionSpecification = [
    "all",
    isBridge,
    ["any", kindIn(ROAD_KINDS), isPavedPath, isUnpavedPath],
  ];
  const bridgeWidth = (extra: number, trailExtra: number) =>
    roadWidth(extra, (zoom) => [
      "case",
      isUnpavedPath,
      widthAt(WIDTHS.trail, zoom) + trailExtra,
      widthAt(paved, zoom) + extra,
    ]);
  /** The dashed lines of the trails and the steps: on the ground, or on top of a bridge. */
  const trailLines = (onBridge: boolean) =>
    Arr.map(
      [
        { id: "trail", detail: ["!", detailIs("steps")], dash: [3.3, 2.3] },
        { id: "steps", detail: detailIs("steps"), dash: [1, 1] },
      ] satisfies ReadonlyArray<{
        id: string;
        detail: ExpressionSpecification;
        dash: Array<number>;
      }>,
      ({ id, detail, dash }) =>
        ({
          ...roadLine,
          id: onBridge ? `bridge_${id}` : id,
          minzoom: onBridge ? 13 : 12,
          filter: ["all", isUnpavedPath, detail, ...(onBridge ? [isBridge] : [])],
          layout: { "line-join": "round" },
          paint: {
            "line-color": theme.trail,
            "line-width": width(WIDTHS.trail),
            "line-dasharray": dash,
          },
        }) satisfies LayerSpecification,
    );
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
          "forest",
          theme.woods,
          ["grassland", "scrub"],
          theme.heath,
          "barren",
          theme.sand,
          theme.ground,
        ],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 1, 10, 0],
      },
    },
    landuse("landuse_built", BUILT_KINDS, theme.built),
    landuse("landuse_park", MAP_PARK_KINDS, theme.park),
    landuse("landuse_heath", MAP_HEATH_KINDS, theme.heath),
    landuse("landuse_sand", MAP_SAND_KINDS, theme.sand),
    landuse("landuse_woods", MAP_WOODS_KINDS, theme.woods),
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
      id: "water",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "water",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": theme.water },
    },
    {
      id: "water_shore",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "water",
      minzoom: 11,
      filter: ["==", ["geometry-type"], "Polygon"],
      layout: { "line-join": "round" },
      paint: { "line-color": theme.shore, "line-width": width(WIDTHS.shore) },
    },
    {
      id: "buildings",
      type: "fill",
      source: MAP_BASE_SOURCE,
      "source-layer": "buildings",
      minzoom: 14,
      paint: {
        "fill-color": theme.building,
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0, 15, 1],
      },
    },
    {
      id: "buildings_edge",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "buildings",
      minzoom: 15,
      paint: { "line-color": theme.buildingEdge, "line-width": 0.8 },
    },
    {
      id: "boundaries",
      type: "line",
      source: MAP_BASE_SOURCE,
      "source-layer": "boundaries",
      paint: { "line-color": theme.boundary, "line-width": 0.7, "line-dasharray": [2, 1] },
    },
    {
      ...roadLine,
      id: "roads_tunnel_casing",
      minzoom: 8,
      filter: isRoadTunnel,
      layout: roundLine,
      paint: { "line-color": theme.tunnelCasing, "line-width": roadWidth(EXTRA.road, () => 0) },
    },
    {
      ...roadLine,
      id: "roads_tunnel",
      minzoom: 8,
      filter: isRoadTunnel,
      layout: { "line-join": "round" },
      paint: {
        "line-color": theme.built,
        "line-width": roadWidth(0, () => 0),
        "line-dasharray": [0.67, 0.67],
      },
    },
    {
      ...roadLine,
      id: "roads_rail",
      minzoom: 11,
      filter: kindIs("rail"),
      paint: { "line-color": theme.casing, "line-width": 0.8, "line-dasharray": [3, 2] },
    },
    {
      ...roadLine,
      id: "trail_halo",
      minzoom: 12,
      filter: isUnpavedPath,
      layout: roundLine,
      paint: {
        "line-color": theme.trailHalo,
        "line-opacity": 0.85,
        "line-width": width(WIDTHS.trail, EXTRA.trail),
      },
    },
    ...trailLines(false),
    ...openRoads(true),
    {
      ...roadLine,
      id: "path_paved_casing",
      minzoom: 12,
      filter: isPavedPath,
      layout: roundLine,
      paint: { "line-color": theme.pathPavedCasing, "line-width": width(paved, EXTRA.paved) },
    },
    {
      ...roadLine,
      id: "path_paved",
      minzoom: 12,
      filter: isPavedPath,
      layout: roundLine,
      paint: { "line-color": theme.pathPaved, "line-width": width(paved) },
    },
    ...openRoads(false),
    {
      ...roadLine,
      id: "bridge_casing",
      minzoom: 13,
      filter: isRunnableBridge,
      layout: { "line-join": "round" },
      paint: { "line-color": theme.bridge, "line-width": bridgeWidth(EXTRA.bridge, EXTRA.bridge) },
    },
    {
      ...roadLine,
      id: "bridge_fill",
      minzoom: 13,
      filter: isRunnableBridge,
      layout: { "line-join": "round" },
      paint: {
        "line-color": [
          "case",
          kindIs("minor_road"),
          theme.road,
          kindIn(["major_road", "highway"]),
          theme.roadMajor,
          isUnpavedPath,
          theme.trailHalo,
          theme.pathPaved,
        ],
        "line-width": bridgeWidth(0, EXTRA.deck),
      },
    },
    ...trailLines(true),
  ];
};

/** The upper case text of an area name. */
const areaText = {
  "text-field": ["get", "name"],
  "text-font": [MAP_FONTS.medium],
  "text-size": 11,
  "text-transform": "uppercase",
  "text-letter-spacing": 0.08,
  "text-max-width": 8,
} satisfies Extract<LayerSpecification, { type: "symbol" }>["layout"];

/** The label layers of the base map. They need the glyph files. A later layer wins a place. */
const labelLayers = (theme: MapTheme): Array<LayerSpecification> => {
  const roadNames = (id: string, minzoom: number, filter: ExpressionSpecification) =>
    ({
      id,
      type: "symbol",
      source: MAP_BASE_SOURCE,
      "source-layer": "roads",
      minzoom,
      filter,
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "name"],
        "text-font": [MAP_FONTS.regular],
        "text-size": 11,
      },
      paint: { "text-color": theme.labelRoad, ...halo(theme.ground) },
    }) satisfies LayerSpecification;
  const places = (id: string, minzoom: number, details: ReadonlyArray<string>, sizes: Stops) =>
    ({
      id,
      type: "symbol",
      source: MAP_BASE_SOURCE,
      "source-layer": "places",
      minzoom,
      filter: ["all", kindIs("locality"), valueIn("kind_detail", details)],
      layout: {
        "text-field": ["get", "name"],
        "text-font": [MAP_FONTS.medium],
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          ...Arr.flatMap(sizes, ([zoom, pixels]) => [zoom, pixels]),
        ],
        "text-max-width": 8,
        "symbol-sort-key": ["get", "min_zoom"],
      },
      paint: { "text-color": theme.labelCity, ...halo(theme.ground) },
    }) satisfies LayerSpecification;
  return [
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
      paint: { "text-color": theme.labelWater, ...halo(theme.ground) },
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
      paint: { "text-color": theme.labelWater, ...halo(theme.water) },
    },
    roadNames("paths_label", 15, ["any", isPavedPath, isUnpavedPath]),
    roadNames("roads_label", 14, kindIn(ROAD_KINDS)),
    {
      id: "green_label",
      type: "symbol",
      source: MAP_BASE_SOURCE,
      "source-layer": "pois",
      minzoom: 12,
      filter: kindIn([
        "park",
        "forest",
        "garden",
        "nature_reserve",
        "national_park",
        "protected_area",
        "heath",
        "scrub",
      ]),
      layout: areaText,
      paint: { "text-color": theme.labelGreen, ...halo(theme.ground) },
    },
    {
      id: "places_neighbourhood",
      type: "symbol",
      source: MAP_BASE_SOURCE,
      "source-layer": "places",
      minzoom: 12,
      filter: kindIn(["neighbourhood", "macrohood"]),
      layout: { ...areaText, "symbol-sort-key": ["get", "min_zoom"] },
      paint: { "text-color": theme.labelSuburb, ...halo(theme.ground) },
    },
    places(
      "places_village",
      10,
      ["village", "hamlet", "locality"],
      [
        [10, 11],
        [14, 12.5],
      ],
    ),
    places(
      "places_town",
      7,
      ["town"],
      [
        [7, 11.5],
        [14, 14],
      ],
    ),
    places(
      "places_city",
      0,
      ["city"],
      [
        [5, 12],
        [10, 14],
        [14, 17],
      ],
    ),
  ];
};

/**
 * The Leveret Heath style at one of three levels:
 *
 * - without `tiles`: the GeoJSON source and the overlay layers only,
 *   so the client makes zero tile requests;
 * - with `tiles` and without `glyphs`: the base map without labels;
 * - with both: the base map with labels.
 */
export const leveretMapStyle = (options: MapStyleOptions): StyleSpecification => {
  const theme = mapThemes[options.theme];
  const overlay: Record<string, SourceSpecification> = {
    [MAP_ROUTE_SOURCE]: emptyCollection,
  };
  if (options.tiles === null) {
    return {
      version: 8,
      name: "Leveret Heath",
      sources: overlay,
      layers: routeLayers(options.theme),
    };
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
    ...baseLayers(options.theme),
    ...(options.glyphs === null ? [] : labelLayers(theme)),
    ...routeLayers(options.theme),
  ];
  return options.glyphs === null
    ? { version: 8, name: "Leveret Heath", sources, layers }
    : { version: 8, name: "Leveret Heath", glyphs: options.glyphs, sources, layers };
};
