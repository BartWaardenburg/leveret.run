/**
 * Decodes one Protomaps MVT tile into route-pack candidate features in tile
 * coordinates using `@mapbox/vector-tile` and `pbf`.
 */
import type { RoutePackClass } from "@leveret/models/RoutePack";
import { MAP_OPEN_GREEN_KINDS, MAP_WOODS_KINDS } from "@leveret/tokens/mapStyle";
import { classifyRings, VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/** A point in MVT tile pixel coordinates (`[0..extent]`, buffer may lie outside). */
export interface TilePoint {
  readonly x: number;
  readonly y: number;
}

/** A decoded line feature in tile coordinates. */
interface MvtLineFeature {
  readonly kind: RoutePackClass;
  readonly geometry: "line";
  readonly extent: number;
  readonly lines: ReadonlyArray<ReadonlyArray<TilePoint>>;
}

/** A decoded polygon feature in tile coordinates (list of polygons, each a list of rings). */
interface MvtPolygonFeature {
  readonly kind: RoutePackClass;
  readonly geometry: "polygon";
  readonly extent: number;
  readonly polygons: ReadonlyArray<ReadonlyArray<ReadonlyArray<TilePoint>>>;
}

type MvtFeature = MvtLineFeature | MvtPolygonFeature;

const WOODS_SET: ReadonlySet<string> = new Set(MAP_WOODS_KINDS);
const OPEN_GREEN_SET: ReadonlySet<string> = new Set(MAP_OPEN_GREEN_KINDS);
const MAJOR_ROADS_SET: ReadonlySet<string> = new Set(["highway", "major_road"]);
const PATH_ROADS_SET: ReadonlySet<string> = new Set(["path", "other"]);

const stringProp = (
  props: Readonly<Record<string, number | string | boolean>>,
  key: string,
): string | null => {
  const value = props[key];
  return typeof value === "string" ? value : null;
};

const isTunnel = (props: Readonly<Record<string, number | string | boolean>>): boolean => {
  const value = props["is_tunnel"];
  return value === true || value === 1;
};

const classifyRoad = (
  props: Readonly<Record<string, number | string | boolean>>,
): RoutePackClass | null => {
  if (isTunnel(props)) {
    return null;
  }
  const kind = stringProp(props, "kind");
  if (kind === null) {
    return null;
  }
  if (MAJOR_ROADS_SET.has(kind)) {
    return "roadMajor";
  }
  if (kind === "minor_road") {
    return "roadMinor";
  }
  if (PATH_ROADS_SET.has(kind) && stringProp(props, "kind_detail") !== "pier") {
    return "path";
  }
  return null;
};

const classifyLanduse = (
  props: Readonly<Record<string, number | string | boolean>>,
): RoutePackClass | null => {
  const kind = stringProp(props, "kind");
  if (kind === null) {
    return null;
  }
  if (WOODS_SET.has(kind)) {
    return "woods";
  }
  if (OPEN_GREEN_SET.has(kind)) {
    return "open";
  }
  return null;
};

const decodeFeature = (
  layerName: "water" | "landuse" | "roads",
  feature: VectorTileFeature,
): MvtFeature | null => {
  if (layerName === "water") {
    if (feature.type === 3) {
      return {
        kind: "waterArea",
        geometry: "polygon",
        extent: feature.extent,
        polygons: classifyRings(feature.loadGeometry()),
      };
    }
    if (feature.type === 2) {
      return {
        kind: "waterLine",
        geometry: "line",
        extent: feature.extent,
        lines: feature.loadGeometry(),
      };
    }
    return null;
  }
  if (layerName === "landuse" && feature.type === 3) {
    const kind = classifyLanduse(feature.properties);
    return kind === null
      ? null
      : {
          kind,
          geometry: "polygon",
          extent: feature.extent,
          polygons: classifyRings(feature.loadGeometry()),
        };
  }
  if (layerName === "roads" && feature.type === 2) {
    const kind = classifyRoad(feature.properties);
    return kind === null
      ? null
      : {
          kind,
          geometry: "line",
          extent: feature.extent,
          lines: feature.loadGeometry(),
        };
  }
  return null;
};

const SOURCE_LAYERS: ReadonlyArray<"water" | "landuse" | "roads"> = ["water", "landuse", "roads"];

/** Decodes the `water`, `landuse`, and `roads` layers of one uncompressed MVT tile. */
export const decodeMvtTile = (bytes: Uint8Array): ReadonlyArray<MvtFeature> => {
  const tile = new VectorTile(new PbfReader(bytes));
  const out: Array<MvtFeature> = [];
  for (const layerName of SOURCE_LAYERS) {
    const layer = tile.layers[layerName];
    if (layer === undefined) {
      continue;
    }
    for (let i = 0; i < layer.length; i += 1) {
      const decoded = decodeFeature(layerName, layer.feature(i));
      if (decoded !== null) {
        out.push(decoded);
      }
    }
  }
  return out;
};
