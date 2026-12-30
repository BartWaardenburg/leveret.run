/**
 * The contract between the map entry `src/map.ts` and the `MapCanvas`
 * component. It holds types only, so neither side loads the other's code:
 * the client bundle has no MapLibre code, and the map entry has no Effect code.
 */
import type { leveretMapStyle } from "@leveret/tokens/mapStyle";
import type { MapData } from "./mapData.ts";

/** A MapLibre style document of the Leveret Heath style. */
export type MapStyle = ReturnType<typeof leveretMapStyle>;

/** A control point of a route that the builder moves. */
export type MapWaypoint = MapData["waypoints"][number];

/**
 * How a map behaves:
 *
 * - `none`: a still picture for a card, created when the card nears the viewport;
 * - `view`: pan and zoom that keep the page scroll, and the arrow keys;
 * - `edit`: every gesture, the keyboard, and draggable waypoints.
 */
type MapInteraction = "none" | "view" | "edit";

/** A one-colour image of the style, as a signed distance field. */
export interface MapImage {
  readonly id: string;
  /** The width and the height, in pixels. */
  readonly size: number;
  /** The alpha of each pixel from 0 to 255, row by row. */
  readonly alpha: ReadonlyArray<number>;
}

/** The settings of one map. */
export interface MapOptions {
  readonly style: MapStyle;
  /** The direction chevron of the route line. */
  readonly chevron: MapImage;
  readonly interactive: MapInteraction;
  readonly gestureText: { readonly desktop: string; readonly touch: string };
  /** Calls `run` after the time that a new map waits for its tiles. The result cancels the call. */
  readonly afterTileLimit: (run: () => void) => () => void;
  /** The marks that show when `toPixels` places each mark. */
  readonly shownMarks: (
    marks: MapData["marks"],
    toPixels: (mark: MapData["marks"][number]) => { readonly x: number; readonly y: number },
  ) => MapData["marks"];
  /** How many pixels the start and the finish move, so that they stand side by side. */
  readonly endOffsets: (
    marks: MapData["marks"],
    toPixels: (mark: MapData["marks"][number]) => { readonly x: number; readonly y: number },
  ) => ReadonlyArray<{
    readonly mark: MapData["marks"][number];
    readonly x: number;
    readonly y: number;
  }>;
}

/** What a map reports to its component. */
export type MapEvent =
  | { readonly type: "ready" }
  | { readonly type: "failed"; readonly reason: string }
  | {
      readonly type: "moved";
      readonly metresPerPixel: number;
      /** The position at the centre of the camera. */
      readonly center: { readonly lon: number; readonly lat: number };
    }
  | { readonly type: "clicked"; readonly lon: number; readonly lat: number }
  | {
      readonly type: "waypointMoved";
      readonly id: string;
      readonly lon: number;
      readonly lat: number;
    }
  | { readonly type: "waypointSelected"; readonly id: string };

/** A mounted map. */
export interface LeveretMap {
  readonly setData: (data: MapData) => void;
  readonly setStyle: (style: MapStyle) => void;
  readonly fit: () => void;
  readonly zoomBy: (delta: number) => void;
  /** Moves the camera by pixels: `x` to the east, `y` to the south. */
  readonly panBy: (x: number, y: number) => void;
  readonly remove: () => void;
}

/** The exports of the map entry `/map.js`. */
export interface LeveretMapModule {
  readonly mountLeveretMap: (
    host: HTMLElement,
    options: MapOptions,
    data: MapData,
    emit: (event: MapEvent) => void,
  ) => LeveretMap;
}
