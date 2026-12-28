/**
 * Route corridor spatial index in local metres and z14 tile enumeration.
 */
import type { MapBounds } from "@leveret/contract/Maps";
import { EARTH_RADIUS_M, type GeoPoint, haversineM, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";

/** Slippy map tile coordinate. */
interface TileCoord {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

interface PlanePoint {
  readonly x: number;
  readonly y: number;
}

interface PlaneSegment {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

interface GridBounds {
  minCx: number;
  maxCx: number;
  minCy: number;
  maxCy: number;
}

/** Spatial grid cell size in metres. */
const GRID_CELL_M = 256;

/** Sample spacing along the watch line for tile enumeration and polygon containment, in metres. */
const SAMPLE_STEP_M = 100;

/** Maximum route length accepted by the route pack builder, in metres (250 km). */
export const MAX_CORRIDOR_ROUTE_M = 250_000;

/** Maximum z14 tiles enumerated for one route corridor. */
const MAX_CORRIDOR_TILES = 128;

const DEG_TO_RAD = Math.PI / 180;
const METRES_PER_DEG_LAT = EARTH_RADIUS_M * DEG_TO_RAD;

const cellKey = (cx: number, cy: number): string => `${cx}:${cy}`;

const segmentDistanceSq = (px: number, py: number, seg: PlaneSegment): number => {
  const dx = seg.bx - seg.ax;
  const dy = seg.by - seg.ay;
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - seg.ax) * dx + (py - seg.ay) * dy) / lenSq));
  const rx = px - (seg.ax + t * dx);
  const ry = py - (seg.ay + t * dy);
  return rx * rx + ry * ry;
};

const cross2 = (ox: number, oy: number, ax: number, ay: number, bx: number, by: number): number =>
  (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);

const onBox = (px: number, py: number, seg: PlaneSegment): boolean =>
  px >= Math.min(seg.ax, seg.bx) - 1e-9 &&
  px <= Math.max(seg.ax, seg.bx) + 1e-9 &&
  py >= Math.min(seg.ay, seg.by) - 1e-9 &&
  py <= Math.max(seg.ay, seg.by) + 1e-9;

const segmentsIntersect = (s1: PlaneSegment, s2: PlaneSegment): boolean => {
  const d1 = cross2(s2.ax, s2.ay, s2.bx, s2.by, s1.ax, s1.ay);
  const d2 = cross2(s2.ax, s2.ay, s2.bx, s2.by, s1.bx, s1.by);
  const d3 = cross2(s1.ax, s1.ay, s1.bx, s1.by, s2.ax, s2.ay);
  const d4 = cross2(s1.ax, s1.ay, s1.bx, s1.by, s2.bx, s2.by);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return (
    (d1 === 0 && onBox(s1.ax, s1.ay, s2)) ||
    (d2 === 0 && onBox(s1.bx, s1.by, s2)) ||
    (d3 === 0 && onBox(s2.ax, s2.ay, s1)) ||
    (d4 === 0 && onBox(s2.bx, s2.by, s1))
  );
};

const segmentsDistanceSq = (s1: PlaneSegment, s2: PlaneSegment): number => {
  if (segmentsIntersect(s1, s2)) {
    return 0;
  }
  return Math.min(
    segmentDistanceSq(s1.ax, s1.ay, s2),
    segmentDistanceSq(s1.bx, s1.by, s2),
    segmentDistanceSq(s2.ax, s2.ay, s1),
    segmentDistanceSq(s2.bx, s2.by, s1),
  );
};

/** Samples `line` at most every `stepM` metres, always including vertices and endpoints. */
const sampleLineM = (
  line: ReadonlyArray<GeoPoint>,
  stepM = SAMPLE_STEP_M,
): ReadonlyArray<GeoPoint> => {
  const first = line[0];
  if (first === undefined) {
    return [];
  }
  const out: Array<GeoPoint> = [first];
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1];
    const b = line[i];
    if (a === undefined || b === undefined) {
      continue;
    }
    const dist = haversineM(a, b);
    const steps = Math.max(1, Math.ceil(dist / stepM));
    for (let s = 1; s <= steps; s += 1) {
      const share = s / steps;
      out.push({
        lat: a.lat + (b.lat - a.lat) * share,
        lon: a.lon + (b.lon - a.lon) * share,
      });
    }
  }
  return out;
};

/** A spatial index of a route's segments in local metres. */
export interface RouteCorridor {
  /** Exact distance from segment `(a, b)` to the nearest route segment, or `Infinity` if beyond `maxDistanceM`. */
  readonly segmentDistanceToRouteM: (a: GeoPoint, b: GeoPoint, maxDistanceM: number) => number;
  /** Returns `true` when any sampled route point lies inside the open polygon `ring`. */
  readonly ringContainsRoutePoint: (ring: ReadonlyArray<GeoPoint>) => boolean;
}

const pointInRing = (px: number, py: number, ring: ReadonlyArray<PlanePoint>): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (a === undefined || b === undefined) {
      continue;
    }
    const crosses = a.y > py !== b.y > py;
    if (crosses && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
};

const geoExtent = (
  points: ReadonlyArray<GeoPoint>,
): {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
} | null => {
  if (points.length === 0) {
    return null;
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const pt of points) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lon < minLon) minLon = pt.lon;
    if (pt.lon > maxLon) maxLon = pt.lon;
  }
  return { minLat, maxLat, minLon, maxLon };
};

const addToCell = (
  grid: Map<string, Array<number>>,
  bounds: GridBounds,
  cx: number,
  cy: number,
  segIdx: number,
): void => {
  if (cx < bounds.minCx) bounds.minCx = cx;
  if (cx > bounds.maxCx) bounds.maxCx = cx;
  if (cy < bounds.minCy) bounds.minCy = cy;
  if (cy > bounds.maxCy) bounds.maxCy = cy;
  const key = cellKey(cx, cy);
  const bucket = grid.get(key);
  if (bucket === undefined) {
    grid.set(key, [segIdx]);
  } else if (bucket[bucket.length - 1] !== segIdx) {
    bucket.push(segIdx);
  }
};

/** Walks only the grid cells touched by `seg` (O(length / cellSize) instead of full bbox). */
const insertSegmentInGrid = (
  grid: Map<string, Array<number>>,
  bounds: GridBounds,
  seg: PlaneSegment,
  segIdx: number,
): void => {
  const len = Math.hypot(seg.bx - seg.ax, seg.by - seg.ay);
  const steps = Math.max(1, Math.ceil(len / (GRID_CELL_M * 0.5)));
  for (let s = 0; s <= steps; s += 1) {
    const t = s / steps;
    const x = seg.ax + (seg.bx - seg.ax) * t;
    const y = seg.ay + (seg.by - seg.ay) * t;
    addToCell(grid, bounds, Math.floor(x / GRID_CELL_M), Math.floor(y / GRID_CELL_M), segIdx);
  }
};

const minBucketSegmentDistanceSq = (
  query: PlaneSegment,
  segments: ReadonlyArray<PlaneSegment>,
  bucket: ReadonlyArray<number> | undefined,
  bestSq: number,
): number => {
  if (bucket === undefined) {
    return bestSq;
  }
  let current = bestSq;
  for (const segIdx of bucket) {
    const seg = segments[segIdx];
    if (seg !== undefined) {
      const dSq = segmentsDistanceSq(query, seg);
      if (dSq < current) {
        current = dSq;
        if (current === 0) {
          return 0;
        }
      }
    }
  }
  return current;
};

/** Builds a spatial grid index for `line`. */
export const makeRouteCorridor = (line: ReadonlyArray<GeoPoint>): RouteCorridor => {
  const extent = geoExtent(line);
  const originLat = extent === null ? 0 : (extent.minLat + extent.maxLat) / 2;
  const originLon = extent === null ? 0 : (extent.minLon + extent.maxLon) / 2;
  const scaleY = METRES_PER_DEG_LAT;
  const scaleX = scaleY * Math.max(1e-6, Math.cos(originLat * DEG_TO_RAD));

  const project = (pt: GeoPoint): PlanePoint => ({
    x: (pt.lon - originLon) * scaleX,
    y: (pt.lat - originLat) * scaleY,
  });

  const segments: Array<PlaneSegment> = [];
  const grid = new Map<string, Array<number>>();
  const gridBounds: GridBounds = {
    minCx: Infinity,
    maxCx: -Infinity,
    minCy: Infinity,
    maxCy: -Infinity,
  };

  for (let i = 1; i < line.length; i += 1) {
    const aGeo = line[i - 1];
    const bGeo = line[i];
    if (aGeo === undefined || bGeo === undefined) {
      continue;
    }
    const a = project(aGeo);
    const b = project(bGeo);
    const seg: PlaneSegment = { ax: a.x, ay: a.y, bx: b.x, by: b.y };
    insertSegmentInGrid(grid, gridBounds, seg, segments.length);
    segments.push(seg);
  }

  const sampledPlane: ReadonlyArray<PlanePoint> = Arr.map(sampleLineM(line), project);

  const segmentDistanceToRouteM = (a: GeoPoint, b: GeoPoint, maxDistanceM: number): number => {
    if (segments.length === 0) {
      return Infinity;
    }
    const pa = project(a);
    const pb = project(b);
    const query: PlaneSegment = { ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y };
    const radiusCells = Math.ceil(maxDistanceM / GRID_CELL_M);
    const cx0 = Math.max(
      gridBounds.minCx,
      Math.floor(Math.min(pa.x, pb.x) / GRID_CELL_M) - radiusCells,
    );
    const cx1 = Math.min(
      gridBounds.maxCx,
      Math.floor(Math.max(pa.x, pb.x) / GRID_CELL_M) + radiusCells,
    );
    const cy0 = Math.max(
      gridBounds.minCy,
      Math.floor(Math.min(pa.y, pb.y) / GRID_CELL_M) - radiusCells,
    );
    const cy1 = Math.min(
      gridBounds.maxCy,
      Math.floor(Math.max(pa.y, pb.y) / GRID_CELL_M) + radiusCells,
    );
    if (cx0 > cx1 || cy0 > cy1) {
      return Infinity;
    }
    const maxSq = maxDistanceM * maxDistanceM;
    let bestSq = Infinity;
    for (let cx = cx0; cx <= cx1; cx += 1) {
      for (let cy = cy0; cy <= cy1; cy += 1) {
        bestSq = minBucketSegmentDistanceSq(query, segments, grid.get(cellKey(cx, cy)), bestSq);
        if (bestSq === 0) {
          return 0;
        }
      }
    }
    return bestSq <= maxSq ? Math.sqrt(bestSq) : Infinity;
  };

  const ringContainsRoutePoint = (ring: ReadonlyArray<GeoPoint>): boolean => {
    if (ring.length < 3 || sampledPlane.length === 0) {
      return false;
    }
    const planeRing = Arr.map(ring, project);
    return Arr.some(sampledPlane, (sample) => pointInRing(sample.x, sample.y, planeRing));
  };

  return { segmentDistanceToRouteM, ringContainsRoutePoint };
};

const clampLat = (lat: number): number => Math.max(-85.05112878, Math.min(85.05112878, lat));

const lonToTileX = (lon: number, zoom: number): number => {
  const n = 2 ** zoom;
  return Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)));
};

const latToTileY = (lat: number, zoom: number): number => {
  const n = 2 ** zoom;
  const rad = clampLat(lat) * DEG_TO_RAD;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return Math.max(0, Math.min(n - 1, y));
};

/** Geographic bounds of a single slippy tile. */
export const tileBounds = (z: number, x: number, y: number): MapBounds => {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  return { west, south, east, north };
};

/** Tells whether two geographic boxes overlap. */
export const boundsOverlap = (a: MapBounds, b: MapBounds): boolean =>
  a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;

/** Geographic bounding box of `line` expanded by `bufferM` metres on each side. */
export const corridorBounds = (
  line: ReadonlyArray<GeoPoint>,
  bufferM: number,
): MapBounds | null => {
  const extent = geoExtent(line);
  if (extent === null) {
    return null;
  }
  const dLat = bufferM / METRES_PER_DEG_LAT;
  const cosLat = Math.max(1e-6, Math.cos(((extent.minLat + extent.maxLat) / 2) * DEG_TO_RAD));
  const dLon = bufferM / (METRES_PER_DEG_LAT * cosLat);
  return {
    west: Math.max(-180, extent.minLon - dLon),
    south: Math.max(-85.05112878, extent.minLat - dLat),
    east: Math.min(180, extent.maxLon + dLon),
    north: Math.min(85.05112878, extent.maxLat + dLat),
  };
};

const addSampleTiles = (
  seen: Map<string, TileCoord>,
  sample: GeoPoint,
  zoom: number,
  bufferM: number,
  dLat: number,
  archiveBounds: MapBounds | null,
): boolean => {
  const cosLat = Math.max(1e-6, Math.cos(sample.lat * DEG_TO_RAD));
  const dLon = bufferM / (METRES_PER_DEG_LAT * cosLat);
  const x0 = lonToTileX(sample.lon - dLon, zoom);
  const x1 = lonToTileX(sample.lon + dLon, zoom);
  const y0 = latToTileY(sample.lat + dLat, zoom);
  const y1 = latToTileY(sample.lat - dLat, zoom);

  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      const key = `${x}:${y}`;
      if (
        !seen.has(key) &&
        (archiveBounds === null || boundsOverlap(tileBounds(zoom, x, y), archiveBounds))
      ) {
        if (seen.size >= MAX_CORRIDOR_TILES) {
          return false;
        }
        seen.set(key, { z: zoom, x, y });
      }
    }
  }
  return true;
};

/**
 * Samples `line` every 100 m and returns all tiles at `zoom` touched by the
 * `bufferM` corridor around it, optionally filtered to tiles overlapping `archiveBounds`.
 * Returns `[]` when the route exceeds `MAX_CORRIDOR_ROUTE_M` or `MAX_CORRIDOR_TILES`.
 */
export const corridorTiles = (
  line: ReadonlyArray<GeoPoint>,
  zoom: number,
  bufferM: number,
  archiveBounds: MapBounds | null = null,
): ReadonlyArray<TileCoord> => {
  if (line.length < 2 || pathDistanceM(line) > MAX_CORRIDOR_ROUTE_M) {
    return [];
  }
  const samples = sampleLineM(line, SAMPLE_STEP_M);
  const seen = new Map<string, TileCoord>();
  const dLat = bufferM / METRES_PER_DEG_LAT;
  for (const sample of samples) {
    if (!addSampleTiles(seen, sample, zoom, bufferM, dLat, archiveBounds)) {
      return [];
    }
  }
  return Array.from(seen.values()).sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
};
