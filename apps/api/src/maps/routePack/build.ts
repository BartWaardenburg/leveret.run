/**
 * Pure `LRP1` route pack builder: decodes z14 MVT tiles, clips features to
 * exact tile bounds, filters to the route corridor, simplifies by class and
 * LOD, and steps down the cap ladder until the pack fits `MAX_ROUTE_PACK_BYTES`.
 */
import {
  MAX_ROUTE_PACK_BYTES,
  ROUTE_PACK_BUFFERS_M,
  ROUTE_PACK_VERSION,
} from "@leveret/contract/RoutePack";
import { type GeoPoint, pathDistanceM, simplifyPolyline } from "@leveret/models/Route";
import {
  encodeRoutePack,
  ringAreaM2,
  ROUTE_PACK_CLASS_CODE,
  ROUTE_PACK_COORD_SCALE,
  ROUTE_PACK_FLAG_DROPPED_CLASSES,
  ROUTE_PACK_MAX_FEATURES,
  ROUTE_PACK_MAX_POINTS,
  type RoutePackClass,
  type RoutePackLayer,
  type RoutePackLod,
  routePackBoundsE5,
  simplifyRing,
} from "@leveret/models/RoutePack";
import * as Arr from "effect/Array";
import { clipLineToTile, clipRingToTile, tilePointToGeo } from "./clip.ts";
import { makeRouteCorridor, MAX_CORRIDOR_ROUTE_M, type RouteCorridor } from "./corridor.ts";
import { decodeMvtTile } from "./mvt.ts";

/** One uncompressed MVT tile ready for the builder. */
export interface RawMvtTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly bytes: Uint8Array;
}

/** Inputs to `buildRoutePack`. */
interface BuildRoutePackInput {
  readonly line: ReadonlyArray<GeoPoint>;
  readonly tiles: ReadonlyArray<RawMvtTile>;
  readonly routeHash: string;
  readonly tilesetHash: string;
  readonly maxBytes?: number;
  readonly maxFeatures?: number;
  readonly maxPoints?: number;
}

interface CandidateLine {
  readonly kind: RoutePackClass;
  readonly tileX: number;
  readonly tileY: number;
  readonly points: ReadonlyArray<GeoPoint>;
}

interface CandidatePolygon {
  readonly kind: RoutePackClass;
  readonly tileX: number;
  readonly tileY: number;
  readonly rings: ReadonlyArray<ReadonlyArray<GeoPoint>>;
}

interface LadderStep {
  readonly bufferM: number;
  readonly roadMinorMaxM: number;
  readonly dropOpen: boolean;
  readonly dropWoods: boolean;
  readonly flags: number;
}

const MIN_LINE_LENGTH_M = 15;
const MIN_POLYGON_AREA_M2 = 400;
const ROAD_MINOR_TIGHT_M = 150;
const LOD1_TOLERANCE_M = 30;

const LOD0_TOLERANCE_M: Readonly<Record<RoutePackClass, number>> = {
  waterArea: 6,
  waterLine: 3,
  woods: 6,
  open: 6,
  roadMajor: 3,
  roadMinor: 3,
  path: 2,
};

const LINE_CLASSES: ReadonlyArray<RoutePackClass> = ["waterLine", "roadMajor", "roadMinor", "path"];

const POLYGON_CLASSES: ReadonlyArray<RoutePackClass> = ["waterArea", "woods", "open"];

const LADDER: ReadonlyArray<LadderStep> = [
  ...Arr.map(ROUTE_PACK_BUFFERS_M, (bufferM): LadderStep => ({
    bufferM,
    roadMinorMaxM: bufferM,
    dropOpen: false,
    dropWoods: false,
    flags: 0,
  })),
  {
    bufferM: ROUTE_PACK_BUFFERS_M[ROUTE_PACK_BUFFERS_M.length - 1] ?? 250,
    roadMinorMaxM: ROAD_MINOR_TIGHT_M,
    dropOpen: false,
    dropWoods: false,
    flags: 0,
  },
  {
    bufferM: ROUTE_PACK_BUFFERS_M[ROUTE_PACK_BUFFERS_M.length - 1] ?? 250,
    roadMinorMaxM: ROAD_MINOR_TIGHT_M,
    dropOpen: true,
    dropWoods: false,
    flags: ROUTE_PACK_FLAG_DROPPED_CLASSES,
  },
  {
    bufferM: ROUTE_PACK_BUFFERS_M[ROUTE_PACK_BUFFERS_M.length - 1] ?? 250,
    roadMinorMaxM: ROAD_MINOR_TIGHT_M,
    dropOpen: true,
    dropWoods: true,
    flags: ROUTE_PACK_FLAG_DROPPED_CLASSES,
  },
];

const clipRawPolygon = (
  rawPolygon: ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number }>>,
  tile: RawMvtTile,
  extent: number,
): ReadonlyArray<ReadonlyArray<GeoPoint>> => {
  const outerRaw = rawPolygon[0];
  if (outerRaw === undefined) {
    return [];
  }
  const clippedOuter = clipRingToTile(outerRaw, extent);
  if (clippedOuter.length < 3) {
    return [];
  }
  const rings: Array<ReadonlyArray<GeoPoint>> = [
    Arr.map(clippedOuter, (pt) => tilePointToGeo(tile.z, tile.x, tile.y, extent, pt)),
  ];
  for (let r = 1; r < rawPolygon.length; r += 1) {
    const holeRaw = rawPolygon[r];
    const clippedHole = holeRaw === undefined ? [] : clipRingToTile(holeRaw, extent);
    if (clippedHole.length >= 3) {
      rings.push(Arr.map(clippedHole, (pt) => tilePointToGeo(tile.z, tile.x, tile.y, extent, pt)));
    }
  }
  return rings;
};

const appendTileLines = (
  out: Array<CandidateLine>,
  tile: RawMvtTile,
  kind: RoutePackClass,
  extent: number,
  rawLines: ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number }>>,
): void => {
  for (const rawLine of rawLines) {
    for (const clipped of clipLineToTile(rawLine, extent)) {
      const points = Arr.map(clipped, (pt) => tilePointToGeo(tile.z, tile.x, tile.y, extent, pt));
      out.push({ kind, tileX: tile.x, tileY: tile.y, points });
    }
  }
};

const appendTilePolygons = (
  out: Array<CandidatePolygon>,
  tile: RawMvtTile,
  kind: RoutePackClass,
  extent: number,
  rawPolygons: ReadonlyArray<
    ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number }>>
  >,
): void => {
  for (const rawPolygon of rawPolygons) {
    const rings = clipRawPolygon(rawPolygon, tile, extent);
    if (rings.length > 0) {
      out.push({ kind, tileX: tile.x, tileY: tile.y, rings });
    }
  }
};

const extractCandidates = (
  tiles: ReadonlyArray<RawMvtTile>,
): {
  readonly lines: ReadonlyArray<CandidateLine>;
  readonly polygons: ReadonlyArray<CandidatePolygon>;
} => {
  const lines: Array<CandidateLine> = [];
  const polygons: Array<CandidatePolygon> = [];

  for (const tile of tiles) {
    for (const feature of decodeMvtTile(tile.bytes)) {
      if (feature.geometry === "line") {
        appendTileLines(lines, tile, feature.kind, feature.extent, feature.lines);
      } else {
        appendTilePolygons(polygons, tile, feature.kind, feature.extent, feature.polygons);
      }
    }
  }

  return { lines, polygons };
};

/** Keeps contiguous runs of segments that pass within `bufferM` of the route. */
const filterLineToCorridor = (
  points: ReadonlyArray<GeoPoint>,
  corridor: RouteCorridor,
  bufferM: number,
): ReadonlyArray<ReadonlyArray<GeoPoint>> => {
  if (points.length < 2) {
    return [];
  }
  const runs: Array<Array<GeoPoint>> = [];
  let current: Array<GeoPoint> = [];

  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (corridor.segmentDistanceToRouteM(a, b, bufferM) <= bufferM) {
      if (current.length === 0) {
        current.push(a);
      }
      current.push(b);
    } else if (current.length >= 2) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length >= 2) {
    runs.push(current);
  }
  return runs;
};

const polygonInCorridor = (
  rings: ReadonlyArray<ReadonlyArray<GeoPoint>>,
  corridor: RouteCorridor,
  bufferM: number,
): boolean => {
  const outer = rings[0];
  if (outer === undefined || outer.length < 3) {
    return false;
  }
  for (let i = 0; i < outer.length; i += 1) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    if (
      a !== undefined &&
      b !== undefined &&
      corridor.segmentDistanceToRouteM(a, b, bufferM) <= bufferM
    ) {
      return true;
    }
  }
  return corridor.ringContainsRoutePoint(outer);
};

interface SortableLine {
  readonly tileX: number;
  readonly tileY: number;
  readonly points: ReadonlyArray<GeoPoint>;
}

interface SortablePolygon {
  readonly tileX: number;
  readonly tileY: number;
  readonly rings: ReadonlyArray<ReadonlyArray<GeoPoint>>;
}

const firstPointKey = (
  pt: GeoPoint | undefined,
): { readonly latE5: number; readonly lonE5: number } => ({
  latE5: pt === undefined ? 0 : Math.round(pt.lat * ROUTE_PACK_COORD_SCALE),
  lonE5: pt === undefined ? 0 : Math.round(pt.lon * ROUTE_PACK_COORD_SCALE),
});

const compareByTileAndFirstPoint = (
  ax: number,
  ay: number,
  aFirst: GeoPoint | undefined,
  aCount: number,
  bx: number,
  by: number,
  bFirst: GeoPoint | undefined,
  bCount: number,
): number => {
  if (ax !== bx) return ax - bx;
  if (ay !== by) return ay - by;
  const ap = firstPointKey(aFirst);
  const bp = firstPointKey(bFirst);
  if (ap.latE5 !== bp.latE5) return ap.latE5 - bp.latE5;
  if (ap.lonE5 !== bp.lonE5) return ap.lonE5 - bp.lonE5;
  return aCount - bCount;
};

const pushSimplifiedLine = (
  target: Array<SortableLine>,
  tileX: number,
  tileY: number,
  run: ReadonlyArray<GeoPoint>,
  toleranceM: number,
): void => {
  const simplified = simplifyPolyline(run, toleranceM);
  if (simplified.length >= 2 && pathDistanceM(simplified) >= MIN_LINE_LENGTH_M) {
    target.push({ tileX, tileY, points: simplified });
  }
};

const collectLineBuckets = (
  candidates: ReadonlyArray<CandidateLine>,
  corridor: RouteCorridor,
  step: LadderStep,
): {
  readonly lod0: Map<RoutePackClass, Array<SortableLine>>;
  readonly lod1Major: Array<SortableLine>;
} => {
  const lod0 = new Map<RoutePackClass, Array<SortableLine>>(
    Arr.map(LINE_CLASSES, (cls) => [cls, []] as const),
  );
  const lod1Major: Array<SortableLine> = [];

  for (const cand of candidates) {
    const limitM = cand.kind === "roadMinor" ? step.roadMinorMaxM : step.bufferM;
    const bucket = lod0.get(cand.kind);
    if (bucket === undefined) {
      continue;
    }
    for (const run of filterLineToCorridor(cand.points, corridor, limitM)) {
      pushSimplifiedLine(bucket, cand.tileX, cand.tileY, run, LOD0_TOLERANCE_M[cand.kind]);
      if (cand.kind === "roadMajor") {
        pushSimplifiedLine(lod1Major, cand.tileX, cand.tileY, run, LOD1_TOLERANCE_M);
      }
    }
  }

  return { lod0, lod1Major };
};

const pushSimplifiedPolygon = (
  target: Array<SortablePolygon> | undefined,
  cand: CandidatePolygon,
  toleranceM: number,
): void => {
  if (target === undefined) {
    return;
  }
  const rings = simplifyPolygonRings(cand.rings, toleranceM);
  if (rings.length > 0) {
    target.push({ tileX: cand.tileX, tileY: cand.tileY, rings });
  }
};

const collectPolygonBuckets = (
  candidates: ReadonlyArray<CandidatePolygon>,
  corridor: RouteCorridor,
  step: LadderStep,
): {
  readonly lod0: Map<RoutePackClass, Array<SortablePolygon>>;
  readonly lod1Water: Array<SortablePolygon>;
  readonly lod1Woods: Array<SortablePolygon>;
} => {
  const lod0 = new Map<RoutePackClass, Array<SortablePolygon>>(
    Arr.map(POLYGON_CLASSES, (cls) => [cls, []] as const),
  );
  const lod1Water: Array<SortablePolygon> = [];
  const lod1Woods: Array<SortablePolygon> = [];

  for (const cand of candidates) {
    const dropped =
      (cand.kind === "open" && step.dropOpen) || (cand.kind === "woods" && step.dropWoods);
    if (dropped || !polygonInCorridor(cand.rings, corridor, step.bufferM)) {
      continue;
    }
    pushSimplifiedPolygon(lod0.get(cand.kind), cand, LOD0_TOLERANCE_M[cand.kind]);
    if (cand.kind === "waterArea") {
      pushSimplifiedPolygon(lod1Water, cand, LOD1_TOLERANCE_M);
    } else if (cand.kind === "woods") {
      pushSimplifiedPolygon(lod1Woods, cand, LOD1_TOLERANCE_M);
    }
  }

  return { lod0, lod1Water, lod1Woods };
};

const sortLineLayer = (
  kind: RoutePackClass,
  lod: RoutePackLod,
  items: Array<SortableLine>,
): RoutePackLayer | null => {
  if (items.length === 0) {
    return null;
  }
  items.sort((a, b) =>
    compareByTileAndFirstPoint(
      a.tileX,
      a.tileY,
      a.points[0],
      a.points.length,
      b.tileX,
      b.tileY,
      b.points[0],
      b.points.length,
    ),
  );
  return { kind, lod, geometry: "line", features: Arr.map(items, (item) => item.points) };
};

const sortPolygonLayer = (
  kind: RoutePackClass,
  lod: RoutePackLod,
  items: Array<SortablePolygon>,
): RoutePackLayer | null => {
  if (items.length === 0) {
    return null;
  }
  items.sort((a, b) =>
    compareByTileAndFirstPoint(
      a.tileX,
      a.tileY,
      a.rings[0]?.[0],
      a.rings[0]?.length ?? 0,
      b.tileX,
      b.tileY,
      b.rings[0]?.[0],
      b.rings[0]?.length ?? 0,
    ),
  );
  return { kind, lod, geometry: "polygon", features: Arr.map(items, (item) => item.rings) };
};

const buildLayersForStep = (
  candidates: {
    readonly lines: ReadonlyArray<CandidateLine>;
    readonly polygons: ReadonlyArray<CandidatePolygon>;
  },
  corridor: RouteCorridor,
  step: LadderStep,
): ReadonlyArray<RoutePackLayer> => {
  const lines = collectLineBuckets(candidates.lines, corridor, step);
  const polys = collectPolygonBuckets(candidates.polygons, corridor, step);

  const maybeLayers: ReadonlyArray<RoutePackLayer | null> = [
    sortPolygonLayer("waterArea", 0, polys.lod0.get("waterArea") ?? []),
    sortLineLayer("waterLine", 0, lines.lod0.get("waterLine") ?? []),
    sortPolygonLayer("woods", 0, polys.lod0.get("woods") ?? []),
    sortPolygonLayer("open", 0, polys.lod0.get("open") ?? []),
    sortLineLayer("roadMajor", 0, lines.lod0.get("roadMajor") ?? []),
    sortLineLayer("roadMinor", 0, lines.lod0.get("roadMinor") ?? []),
    sortLineLayer("path", 0, lines.lod0.get("path") ?? []),
    sortPolygonLayer("waterArea", 1, polys.lod1Water),
    sortPolygonLayer("woods", 1, polys.lod1Woods),
    sortLineLayer("roadMajor", 1, lines.lod1Major),
  ];

  return Arr.filter(maybeLayers, (layer): layer is RoutePackLayer => layer !== null).sort((a, b) =>
    a.lod !== b.lod ? a.lod - b.lod : ROUTE_PACK_CLASS_CODE[a.kind] - ROUTE_PACK_CLASS_CODE[b.kind],
  );
};

const simplifyPolygonRings = (
  rings: ReadonlyArray<ReadonlyArray<GeoPoint>>,
  toleranceM: number,
): ReadonlyArray<ReadonlyArray<GeoPoint>> => {
  const outer = rings[0];
  if (outer === undefined) {
    return [];
  }
  const simplifiedOuter = simplifyRing(outer, toleranceM);
  if (simplifiedOuter.length < 3 || ringAreaM2(simplifiedOuter) < MIN_POLYGON_AREA_M2) {
    return [];
  }
  const out: Array<ReadonlyArray<GeoPoint>> = [simplifiedOuter];
  for (let i = 1; i < rings.length; i += 1) {
    const hole = rings[i];
    if (hole === undefined) {
      continue;
    }
    const simplifiedHole = simplifyRing(hole, toleranceM);
    if (simplifiedHole.length >= 3 && ringAreaM2(simplifiedHole) >= MIN_POLYGON_AREA_M2) {
      out.push(simplifiedHole);
    }
  }
  return out;
};

const featurePointCount = (layer: RoutePackLayer, index: number): number => {
  if (layer.geometry === "line") {
    return layer.features[index]?.length ?? 0;
  }
  const rings = layer.features[index];
  if (rings === undefined) {
    return 0;
  }
  let total = 0;
  for (const ring of rings) {
    total += ring.length;
  }
  return total;
};

const countLayers = (
  layers: ReadonlyArray<RoutePackLayer>,
): { readonly features: number; readonly points: number } => {
  let features = 0;
  let points = 0;
  for (const layer of layers) {
    features += layer.features.length;
    for (let i = 0; i < layer.features.length; i += 1) {
      points += featurePointCount(layer, i);
    }
  }
  return { features, points };
};

/** Priority order for keeping layers when trimming to the feature or point cap. */
const LAYER_KEEP_PRIORITY: Readonly<Record<RoutePackClass, number>> = {
  path: 0,
  roadMajor: 1,
  waterArea: 2,
  waterLine: 3,
  roadMinor: 4,
  woods: 5,
  open: 6,
};

const trimLayerToBudget = (
  layer: RoutePackLayer,
  budget: { features: number; points: number },
): RoutePackLayer | null => {
  let keep = 0;
  for (let i = 0; i < layer.features.length; i += 1) {
    const pts = featurePointCount(layer, i);
    if (budget.features < 1 || budget.points < pts) {
      break;
    }
    budget.features -= 1;
    budget.points -= pts;
    keep += 1;
  }
  if (keep === 0) {
    return null;
  }
  return layer.geometry === "line"
    ? { ...layer, features: layer.features.slice(0, keep) }
    : { ...layer, features: layer.features.slice(0, keep) };
};

const trimLayersToCaps = (
  layers: ReadonlyArray<RoutePackLayer>,
  maxFeatures: number,
  maxPoints: number,
): ReadonlyArray<RoutePackLayer> => {
  const prioritized = [...layers].sort((a, b) =>
    a.lod !== b.lod ? a.lod - b.lod : LAYER_KEEP_PRIORITY[a.kind] - LAYER_KEEP_PRIORITY[b.kind],
  );
  const budget = { features: maxFeatures, points: maxPoints };
  const kept: Array<RoutePackLayer> = [];
  for (const layer of prioritized) {
    const trimmed = trimLayerToBudget(layer, budget);
    if (trimmed !== null) {
      kept.push(trimmed);
    }
  }
  return kept.sort((a, b) =>
    a.lod !== b.lod ? a.lod - b.lod : ROUTE_PACK_CLASS_CODE[a.kind] - ROUTE_PACK_CLASS_CODE[b.kind],
  );
};

const encodeIfWithinLimits = (
  layers: ReadonlyArray<RoutePackLayer>,
  line: ReadonlyArray<GeoPoint>,
  step: LadderStep,
  flags: number,
  routeHash: string,
  tilesetHash: string,
  limits: { readonly maxBytes: number; readonly maxFeatures: number; readonly maxPoints: number },
): Uint8Array | null => {
  if (layers.length === 0) {
    return null;
  }
  const counts = countLayers(layers);
  if (counts.features > limits.maxFeatures || counts.points > limits.maxPoints) {
    return null;
  }
  const bytes = encodeRoutePack({
    version: ROUTE_PACK_VERSION,
    flags,
    bufferM: step.bufferM,
    bounds: routePackBoundsE5(layers, line),
    routeHash,
    tilesetHash,
    layers,
  });
  return bytes !== null && bytes.length <= limits.maxBytes ? bytes : null;
};

/**
 * Pure route pack builder. Returns encoded `LRP1` bytes or `null` when there
 * are no features, the route exceeds `MAX_CORRIDOR_ROUTE_M`, or even the
 * narrowest cap-ladder step exceeds `maxBytes`.
 */
export const buildRoutePack = ({
  line,
  tiles,
  routeHash,
  tilesetHash,
  maxBytes = MAX_ROUTE_PACK_BYTES,
  maxFeatures = ROUTE_PACK_MAX_FEATURES,
  maxPoints = ROUTE_PACK_MAX_POINTS,
}: BuildRoutePackInput): Uint8Array | null => {
  if (line.length < 2 || tiles.length === 0 || pathDistanceM(line) > MAX_CORRIDOR_ROUTE_M) {
    return null;
  }
  const candidates = extractCandidates(tiles);
  if (candidates.lines.length === 0 && candidates.polygons.length === 0) {
    return null;
  }
  const corridor = makeRouteCorridor(line);
  const limits = { maxBytes, maxFeatures, maxPoints };
  let lastLayers: ReadonlyArray<RoutePackLayer> = [];
  let lastStep = LADDER[LADDER.length - 1];

  for (const step of LADDER) {
    const layers = buildLayersForStep(candidates, corridor, step);
    if (layers.length === 0) {
      return null;
    }
    lastLayers = layers;
    lastStep = step;
    const encoded = encodeIfWithinLimits(
      layers,
      line,
      step,
      step.flags,
      routeHash,
      tilesetHash,
      limits,
    );
    if (encoded !== null) {
      return encoded;
    }
  }

  // Final fallback: trim lowest-priority features to meet feature/point caps with bit 0 set.
  if (lastStep !== undefined && lastLayers.length > 0) {
    const trimmed = trimLayersToCaps(lastLayers, maxFeatures, maxPoints);
    return encodeIfWithinLimits(
      trimmed,
      line,
      lastStep,
      ROUTE_PACK_FLAG_DROPPED_CLASSES,
      routeHash,
      tilesetHash,
      limits,
    );
  }

  return null;
};
