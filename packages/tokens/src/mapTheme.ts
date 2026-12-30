/**
 * The colours of the Leveret Heath map per theme: the base map, the route,
 * the marks and the lenses. The values are those of the Paper board M1-01.
 * `mapStyle.ts` draws the map with them, and `render.ts` writes the route
 * part to the Swift tokens.
 */
import { palette } from "./tokens.ts";

/** The two map themes. The web pages are light only, and the phone follows its colour scheme. */
export type MapThemeName = "light" | "dark";

/** The colours of one base map theme, as `#RRGGBB` hex values. */
export interface MapTheme {
  /** The ground of the map, and the halo of the labels. */
  readonly ground: string;
  /** Built areas. */
  readonly built: string;
  readonly building: string;
  readonly buildingEdge: string;
  readonly woods: string;
  /** Parks, grass and other kept green land. */
  readonly park: string;
  /** Heath, scrub and rough grassland. */
  readonly heath: string;
  readonly sand: string;
  readonly water: string;
  /** The edge of a water area. */
  readonly shore: string;
  /** Minor roads. */
  readonly road: string;
  /** Major roads and highways. */
  readonly roadMajor: string;
  /** Road casings and rail. */
  readonly casing: string;
  readonly tunnelCasing: string;
  readonly bridge: string;
  readonly pathPaved: string;
  readonly pathPavedCasing: string;
  /** Unpaved trails, tracks and steps. */
  readonly trail: string;
  readonly trailHalo: string;
  /** City, town and village names. */
  readonly labelCity: string;
  readonly labelSuburb: string;
  readonly labelGreen: string;
  readonly labelWater: string;
  readonly labelRoad: string;
  readonly boundary: string;
}

/**
 * The base map colours of the Paper board M1-01. The light labels of
 * suburbs, green areas, water and roads are darker than on the board, so
 * that each has a contrast of 4.5:1 on the fills that it crosses.
 */
export const mapThemes: Readonly<Record<MapThemeName, MapTheme>> = {
  light: {
    ground: "#F3EEE3",
    built: "#EBE4D6",
    building: "#E3DACA",
    buildingEdge: "#CFC4B0",
    woods: "#C9D7B2",
    park: "#DCE6C6",
    heath: "#E6D9DD",
    sand: "#EFE2C4",
    water: "#C7DADF",
    shore: "#9DBAC3",
    road: "#FFFFFF",
    roadMajor: "#FFFFFF",
    casing: "#D8CDBA",
    tunnelCasing: "#D8CDBA",
    bridge: "#A99C86",
    pathPaved: "#FFFFFF",
    pathPavedCasing: "#A99C86",
    trail: "#6F6048",
    trailHalo: "#F3EEE3",
    labelCity: "#3A362F",
    labelSuburb: "#6C645A",
    labelGreen: "#4F5F3C",
    labelWater: "#3F5E68",
    labelRoad: "#605950",
    boundary: "#CFC3AE",
  },
  dark: {
    ground: "#171613",
    built: "#1D1B17",
    building: "#24221C",
    buildingEdge: "#34312A",
    woods: "#1B2A17",
    park: "#252E1C",
    heath: "#2B2129",
    sand: "#2E281A",
    water: "#12303D",
    shore: "#2F5566",
    road: "#2E2C26",
    roadMajor: "#3A372F",
    casing: "#0E0D0B",
    tunnelCasing: "#34312A",
    bridge: "#6E675A",
    pathPaved: "#8F8672",
    pathPavedCasing: "#0E0D0B",
    trail: "#C2B28D",
    trailHalo: "#171613",
    labelCity: "#E3D6C1",
    labelSuburb: "#9A917F",
    labelGreen: "#9DB07A",
    labelWater: "#6FA0B0",
    labelRoad: "#8F8676",
    boundary: "#34312A",
  },
};

/**
 * The tones of a line on the map. The run tones follow the workout steps,
 * and `route` is a saved or a built route.
 */
export type MapRouteTone = "easy" | "in" | "run" | "over" | "under" | "route";

/**
 * The stroke colour of each tone per theme. The SVG route card reads the
 * light table. Each tone keeps a 3:1 contrast on the casing of its theme.
 */
export const routeToneColors: Readonly<
  Record<MapThemeName, Readonly<Record<MapRouteTone, string>>>
> = {
  light: {
    easy: "#8C8273",
    in: palette.olive,
    run: palette.olive,
    over: palette.deepHeather,
    under: "#8A6C30",
    route: palette.deepOlive,
  },
  dark: {
    easy: "#A39A8A",
    in: "#B6D47A",
    run: "#B6D47A",
    over: "#E3A6CF",
    under: "#E9B45C",
    route: "#B6D47A",
  },
};

/** A colour with its opacity, from 0 to 1. */
export interface MapTint {
  readonly color: string;
  readonly opacity: number;
}

/** The colours of the route line and its marks in one theme. */
export interface MapRouteTheme {
  /** The solid line under the route. */
  readonly casing: string;
  /** The soft outline of the casing: a thin edge in light, a wide glow in dark. */
  readonly outline: MapTint;
  readonly chevron: string;
  /** The planned route under a run. */
  readonly planned: MapTint;
  /** The two parts of the line of a selected range. */
  readonly selectedEdge: string;
  readonly selectedCore: string;
  readonly distanceFill: string;
  readonly distanceRing: MapTint;
  readonly distanceNumber: string;
  readonly startFill: string;
  /** The ring and the triangle of the start. */
  readonly startInk: string;
  readonly finishFill: string;
  /** The ring and the square of the finish. */
  readonly finishInk: string;
  /** The mark of the point that the runner scrubs to. */
  readonly puckHalo: MapTint;
  readonly puckRing: string;
  readonly puckCore: string;
}

/** The route and mark colours of the Paper board M1-01. */
export const mapRouteThemes: Readonly<Record<MapThemeName, MapRouteTheme>> = {
  light: {
    casing: "#FFFFFF",
    outline: { color: "#1F1D1A", opacity: 0.16 },
    chevron: "#FFFFFF",
    planned: { color: "#1F1D1A", opacity: 0.3 },
    selectedEdge: "#7D4470",
    selectedCore: "#FCF7EE",
    distanceFill: "#FFFFFF",
    distanceRing: { color: "#1F1D1A", opacity: 0.3 },
    distanceNumber: "#1F1D1A",
    startFill: "#37422A",
    startInk: "#FFFFFF",
    finishFill: "#FFFFFF",
    finishInk: "#1F1D1A",
    puckHalo: { color: "#C9A9C0", opacity: 0.42 },
    puckRing: "#FFFFFF",
    puckCore: "#7D4470",
  },
  dark: {
    casing: "#0E0D0B",
    outline: { color: "#B6D47A", opacity: 0.16 },
    chevron: "#0E0D0B",
    planned: { color: "#E3D6C1", opacity: 0.3 },
    selectedEdge: "#E3A6CF",
    selectedCore: "#0E0D0B",
    distanceFill: "#171613",
    distanceRing: { color: "#E3D6C1", opacity: 0.45 },
    distanceNumber: "#E3D6C1",
    startFill: "#B6D47A",
    startInk: "#0E0D0B",
    finishFill: "#171613",
    finishInk: "#E3D6C1",
    puckHalo: { color: "#E3A6CF", opacity: 0.28 },
    puckRing: "#0E0D0B",
    puckCore: "#E3A6CF",
  },
};

/** The handle that adds a waypoint on the line of the route builder. The builder is light only. */
export const mapInsertHandle = {
  /** The ring, the plus, and the dashed lines to the waypoints beside it. */
  ink: "#37422A",
  halo: { color: "#37422A", opacity: 0.2 },
  fill: "#FFFFFF",
} as const satisfies Readonly<Record<string, string | MapTint>>;

/** The widths of the parts of the route, in pixels. */
export const MAP_ROUTE_WIDTHS = {
  line: 5,
  easy: 4,
  casing: 9,
  outline: { light: 10.5, dark: 15 },
  planned: 6,
  selectedEdge: 12,
  selectedCore: 6.5,
} as const;

/** The value that colours the route line. */
export type RouteLens = "target" | "power" | "pace" | "heartRate" | "grade";

/**
 * The colours of each lens, from the low to the high step. `target` holds
 * the tones easy, in target, over and under. Each step keeps a 3:1 contrast
 * on the casing of its theme.
 */
export const routeLensRamps: Readonly<
  Record<MapThemeName, Readonly<Record<RouteLens, ReadonlyArray<string>>>>
> = {
  light: {
    target: ["#8C8273", "#56633F", "#7D4470", "#8A6C30"],
    power: ["#B98C33", "#96702A", "#9A5F88", "#7D4470", "#4A2443"],
    pace: ["#899A57", "#748749", "#5F713D", "#4A5832", "#2B3520"],
    heartRate: ["#B583A8", "#A67198", "#925582", "#7D4470", "#522A49"],
    grade: ["#3E6470", "#6F96A1", "#9A9181", "#B5872E", "#8A4B2A"],
  },
  dark: {
    target: ["#A39A8A", "#B6D47A", "#E3A6CF", "#E9B45C"],
    power: ["#7A6431", "#B08A3E", "#C487B3", "#E3A6CF", "#F6DDEE"],
    pace: ["#566639", "#73854A", "#9DB866", "#B6D47A", "#E4F2C2"],
    heartRate: ["#825176", "#9C6A8F", "#C08DB3", "#E3A6CF", "#F8E1F0"],
    grade: ["#7CC3D6", "#4A7C8B", "#7A7165", "#C99A3F", "#F2B46A"],
  },
};
