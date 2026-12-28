/**
 * Clips MVT line and polygon geometries to the exact `[0, extent]` tile box
 * so tile-buffer duplicates from neighbouring tiles are removed, and converts
 * tile pixel coordinates to WGS84 `GeoPoint`s.
 */
import type { GeoPoint } from "@leveret/models/Route";
import type { TilePoint } from "./mvt.ts";

const updateClipInterval = (p: number, q: number, bounds: { t0: number; t1: number }): boolean => {
  if (p === 0) {
    return q >= 0;
  }
  const r = q / p;
  if (p < 0) {
    if (r > bounds.t1) {
      return false;
    }
    bounds.t0 = Math.max(bounds.t0, r);
    return true;
  }
  if (r < bounds.t0) {
    return false;
  }
  bounds.t1 = Math.min(bounds.t1, r);
  return true;
};

/** Clips a single segment `(a, b)` to `[0, extent] x [0, extent]` via Liang-Barsky. */
const clipSegment = (
  a: TilePoint,
  b: TilePoint,
  extent: number,
): readonly [TilePoint, TilePoint] | null => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const bounds = { t0: 0, t1: 1 };
  const edges: ReadonlyArray<readonly [number, number]> = [
    [-dx, a.x],
    [dx, extent - a.x],
    [-dy, a.y],
    [dy, extent - a.y],
  ];
  for (const [p, q] of edges) {
    if (!updateClipInterval(p, q, bounds)) {
      return null;
    }
  }
  return [
    { x: a.x + bounds.t0 * dx, y: a.y + bounds.t0 * dy },
    { x: a.x + bounds.t1 * dx, y: a.y + bounds.t1 * dy },
  ];
};

const pointsEqual = (a: TilePoint, b: TilePoint): boolean =>
  Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

const flushPiece = (pieces: Array<Array<TilePoint>>, current: Array<TilePoint>): void => {
  if (current.length >= 2) {
    pieces.push(current);
  }
};

const appendClippedSegment = (
  pieces: Array<Array<TilePoint>>,
  current: Array<TilePoint>,
  start: TilePoint,
  end: TilePoint,
): Array<TilePoint> => {
  const prev = current[current.length - 1];
  if (prev !== undefined && pointsEqual(prev, start)) {
    if (!pointsEqual(prev, end)) {
      current.push(end);
    }
    return current;
  }
  flushPiece(pieces, current);
  return pointsEqual(start, end) ? [start] : [start, end];
};

/**
 * Clips a polyline in tile coordinates to `[0, extent] x [0, extent]`.
 * A line that exits and re-enters the box splits into separate polylines.
 */
export const clipLineToTile = (
  points: ReadonlyArray<TilePoint>,
  extent: number,
): ReadonlyArray<ReadonlyArray<TilePoint>> => {
  const pieces: Array<Array<TilePoint>> = [];
  let current: Array<TilePoint> = [];

  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const clipped = a === undefined || b === undefined ? null : clipSegment(a, b, extent);
    if (clipped === null) {
      flushPiece(pieces, current);
      current = [];
    } else {
      current = appendClippedSegment(pieces, current, clipped[0], clipped[1]);
    }
  }

  flushPiece(pieces, current);
  return pieces;
};

type Edge = "left" | "right" | "top" | "bottom";

const insideEdge = (point: TilePoint, edge: Edge, extent: number): boolean => {
  switch (edge) {
    case "left":
      return point.x >= 0;
    case "right":
      return point.x <= extent;
    case "top":
      return point.y >= 0;
    case "bottom":
      return point.y <= extent;
  }
};

const intersectEdge = (a: TilePoint, b: TilePoint, edge: Edge, extent: number): TilePoint => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  switch (edge) {
    case "left":
      return { x: 0, y: dx === 0 ? a.y : a.y + ((0 - a.x) * dy) / dx };
    case "right":
      return { x: extent, y: dx === 0 ? a.y : a.y + ((extent - a.x) * dy) / dx };
    case "top":
      return { x: dy === 0 ? a.x : a.x + ((0 - a.y) * dx) / dy, y: 0 };
    case "bottom":
      return { x: dy === 0 ? a.x : a.x + ((extent - a.y) * dx) / dy, y: extent };
  }
};

const clipRingAgainstEdge = (
  ring: ReadonlyArray<TilePoint>,
  edge: Edge,
  extent: number,
): ReadonlyArray<TilePoint> => {
  if (ring.length === 0) {
    return [];
  }
  const out: Array<TilePoint> = [];
  let prev = ring[ring.length - 1];
  if (prev === undefined) {
    return [];
  }
  let prevInside = insideEdge(prev, edge, extent);
  for (const curr of ring) {
    const currInside = insideEdge(curr, edge, extent);
    if (currInside) {
      if (!prevInside) {
        out.push(intersectEdge(prev, curr, edge, extent));
      }
      out.push(curr);
    } else if (prevInside) {
      out.push(intersectEdge(prev, curr, edge, extent));
    }
    prev = curr;
    prevInside = currInside;
  }
  return out;
};

const CLIP_EDGES: ReadonlyArray<Edge> = ["left", "right", "top", "bottom"];

/**
 * Clips a polygon ring (closed or open) to `[0, extent] x [0, extent]` using
 * Sutherland-Hodgman. Returns an open ring (no repeated last vertex) with at
 * least 3 vertices, or an empty array when clipped away.
 */
export const clipRingToTile = (
  ring: ReadonlyArray<TilePoint>,
  extent: number,
): ReadonlyArray<TilePoint> => {
  const first = ring[0];
  const last = ring[ring.length - 1];
  const open =
    first !== undefined && last !== undefined && ring.length > 1 && pointsEqual(first, last)
      ? ring.slice(0, -1)
      : ring;
  if (open.length < 3) {
    return [];
  }
  let clipped: ReadonlyArray<TilePoint> = open;
  for (const edge of CLIP_EDGES) {
    clipped = clipRingAgainstEdge(clipped, edge, extent);
    if (clipped.length < 3) {
      return [];
    }
  }
  return clipped;
};

/** Converts one tile pixel coordinate `(x, y)` in tile `(z, tileX, tileY)` to WGS84 degrees. */
export const tilePointToGeo = (
  z: number,
  tileX: number,
  tileY: number,
  extent: number,
  point: TilePoint,
): GeoPoint => {
  const n = 2 ** z;
  const lon = ((tileX + point.x / extent) / n) * 360 - 180;
  const mercY = Math.PI * (1 - (2 * (tileY + point.y / extent)) / n);
  const lat = (Math.atan(Math.sinh(mercY)) * 180) / Math.PI;
  return { lat, lon };
};
