/**
 * Binary codec and geometry helpers for the `LRP1` watch route pack format
 * (docs/architecture/decisions/0007-maps-and-routes.md).
 * Pure functions only: zero external imports and zero I/O.
 */
import { EARTH_RADIUS_M, type GeoPoint, simplifyPolyline } from "./Route.ts";

/** The magic header of a version 1 route pack (`"LRP1"`). */
export const ROUTE_PACK_MAGIC = "LRP1";

/** The wire version of the `LRP1` route pack format. */
export const ROUTE_PACK_FORMAT_VERSION = 1;

/** Flag bit 0: the builder dropped classes to meet the byte cap. */
export const ROUTE_PACK_FLAG_DROPPED_CLASSES = 1;

/** The coordinate scale of the pack: 1e-5 degrees (5 decimal places). */
export const ROUTE_PACK_COORD_SCALE = 100_000;

/** The header size of an `LRP1` pack in bytes. */
const HEADER_BYTES = 41;

/** The layer header size in bytes: class (1) + lod (1) + geometry (1) + byteLength (4). */
const LAYER_HEADER_BYTES = 7;

/** Maximum features allowed in one `LRP1` pack (enforced by builder and decoder). */
export const ROUTE_PACK_MAX_FEATURES = 20_000;

/** Maximum points allowed in one `LRP1` pack (enforced by builder and decoder). */
export const ROUTE_PACK_MAX_POINTS = 200_000;

/** Feature class identifiers on the wire. */
export const ROUTE_PACK_CLASS_CODE = {
  waterArea: 1,
  waterLine: 2,
  woods: 3,
  open: 4,
  roadMajor: 5,
  roadMinor: 6,
  path: 7,
} as const;

/** Feature class names of a route pack. */
export type RoutePackClass = keyof typeof ROUTE_PACK_CLASS_CODE;

/** Wire geometry kind: 1 for polylines, 2 for polygons. */
export type RoutePackGeometry = "line" | "polygon";

/** Level of detail: 0 for zoom-level detail, 1 for whole-route overview. */
export type RoutePackLod = 0 | 1;

/** Bounding box of a route pack on the 1e-5 degree grid. */
export interface RoutePackBoundsE5 {
  /** South edge in 1e-5 degrees. */
  readonly originLatE5: number;
  /** West edge in 1e-5 degrees. */
  readonly originLonE5: number;
  /** Height in 1e-5 degrees. */
  readonly extentLatE5: number;
  /** Width in 1e-5 degrees. */
  readonly extentLonE5: number;
}

/** One line layer of a route pack. */
export interface RoutePackLineLayer {
  readonly kind: RoutePackClass;
  readonly lod: RoutePackLod;
  readonly geometry: "line";
  readonly features: ReadonlyArray<ReadonlyArray<GeoPoint>>;
}

/** One polygon layer of a route pack. Each feature is a list of open rings. */
export interface RoutePackPolygonLayer {
  readonly kind: RoutePackClass;
  readonly lod: RoutePackLod;
  readonly geometry: "polygon";
  readonly features: ReadonlyArray<ReadonlyArray<ReadonlyArray<GeoPoint>>>;
}

/** One layer of a route pack. */
export type RoutePackLayer = RoutePackLineLayer | RoutePackPolygonLayer;

/** A decoded or encodable `LRP1` route pack. */
export interface RoutePack {
  readonly version: number;
  readonly flags: number;
  /** Band width on each side of the route, in metres. */
  readonly bufferM: number;
  readonly bounds: RoutePackBoundsE5;
  /** 16 lowercase hexadecimal characters matching `WatchRoute.hash`. */
  readonly routeHash: string;
  /** 16 lowercase hexadecimal characters from the first 8 bytes of SHA-256 of `tilesetId`. */
  readonly tilesetHash: string;
  readonly layers: ReadonlyArray<RoutePackLayer>;
}

const CODE_TO_CLASS: ReadonlyMap<number, RoutePackClass> = new Map([
  [1, "waterArea"],
  [2, "waterLine"],
  [3, "woods"],
  [4, "open"],
  [5, "roadMajor"],
  [6, "roadMinor"],
  [7, "path"],
]);

const CLASS_GEOMETRY_CODE: Readonly<Record<RoutePackClass, 1 | 2>> = {
  waterArea: 2,
  waterLine: 1,
  woods: 2,
  open: 2,
  roadMajor: 1,
  roadMinor: 1,
  path: 1,
};

const HEX_CHARS = "0123456789abcdef";

const HEX_NIBBLES: ReadonlyMap<string, number> = new Map([
  ["0", 0],
  ["1", 1],
  ["2", 2],
  ["3", 3],
  ["4", 4],
  ["5", 5],
  ["6", 6],
  ["7", 7],
  ["8", 8],
  ["9", 9],
  ["a", 10],
  ["b", 11],
  ["c", 12],
  ["d", 13],
  ["e", 14],
  ["f", 15],
  ["A", 10],
  ["B", 11],
  ["C", 12],
  ["D", 13],
  ["E", 14],
  ["F", 15],
]);

/** Converts a 16-character hex string into 8 bytes, or `null` if invalid. */
export const hexToBytes8 = (hex: string): Uint8Array | null => {
  if (hex.length !== 16) {
    return null;
  }
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) {
    const hi = HEX_NIBBLES.get(hex[i * 2] ?? "");
    const lo = HEX_NIBBLES.get(hex[i * 2 + 1] ?? "");
    if (hi === undefined || lo === undefined) {
      return null;
    }
    out[i] = (hi << 4) | lo;
  }
  return out;
};

/** Converts 8 bytes into a 16-character lowercase hex string. */
export const bytesToHex = (
  bytes: Uint8Array,
  offset = 0,
  length = bytes.length - offset,
): string => {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const b = bytes[offset + i] ?? 0;
    out += (HEX_CHARS[(b >>> 4) & 0x0f] ?? "0") + (HEX_CHARS[b & 0x0f] ?? "0");
  }
  return out;
};

const writeVarint = (out: Array<number>, value: number): void => {
  let rest = value >>> 0;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
};

const writeZigZagVarint = (out: Array<number>, value: number): void => {
  const encoded = ((value << 1) ^ (value >> 31)) >>> 0;
  writeVarint(out, encoded);
};

const toE5 = (degrees: number): number => Math.round(degrees * ROUTE_PACK_COORD_SCALE);

const encodeLineLayerBody = (
  features: ReadonlyArray<ReadonlyArray<GeoPoint>>,
  originLatE5: number,
  originLonE5: number,
): ReadonlyArray<number> => {
  const body: Array<number> = [];
  writeVarint(body, features.length);
  for (const points of features) {
    writeVarint(body, points.length);
    let prevLat = originLatE5;
    let prevLon = originLonE5;
    for (const point of points) {
      const latE5 = toE5(point.lat);
      const lonE5 = toE5(point.lon);
      writeZigZagVarint(body, latE5 - prevLat);
      writeZigZagVarint(body, lonE5 - prevLon);
      prevLat = latE5;
      prevLon = lonE5;
    }
  }
  return body;
};

const encodePolygonLayerBody = (
  features: ReadonlyArray<ReadonlyArray<ReadonlyArray<GeoPoint>>>,
  originLatE5: number,
  originLonE5: number,
): ReadonlyArray<number> => {
  const body: Array<number> = [];
  writeVarint(body, features.length);
  for (const rings of features) {
    writeVarint(body, rings.length);
    let prevLat = originLatE5;
    let prevLon = originLonE5;
    for (const ring of rings) {
      writeVarint(body, ring.length);
      for (const point of ring) {
        const latE5 = toE5(point.lat);
        const lonE5 = toE5(point.lon);
        writeZigZagVarint(body, latE5 - prevLat);
        writeZigZagVarint(body, lonE5 - prevLon);
        prevLat = latE5;
        prevLon = lonE5;
      }
    }
  }
  return body;
};

/**
 * Encodes a `RoutePack` into the `LRP1` little-endian binary format.
 * Returns `null` when `routeHash` or `tilesetHash` is not 16 hex characters,
 * or when `layers.length` exceeds 255.
 */
export const encodeRoutePack = (pack: RoutePack): Uint8Array | null => {
  const routeHashBytes = hexToBytes8(pack.routeHash);
  const tilesetHashBytes = hexToBytes8(pack.tilesetHash);
  if (routeHashBytes === null || tilesetHashBytes === null || pack.layers.length > 255) {
    return null;
  }

  const encodedLayers: Array<{
    readonly classCode: number;
    readonly lod: number;
    readonly geometryCode: number;
    readonly body: ReadonlyArray<number>;
  }> = [];
  let totalBytes = HEADER_BYTES;

  for (const layer of pack.layers) {
    const body =
      layer.geometry === "line"
        ? encodeLineLayerBody(layer.features, pack.bounds.originLatE5, pack.bounds.originLonE5)
        : encodePolygonLayerBody(layer.features, pack.bounds.originLatE5, pack.bounds.originLonE5);
    encodedLayers.push({
      classCode: ROUTE_PACK_CLASS_CODE[layer.kind],
      lod: layer.lod,
      geometryCode: layer.geometry === "line" ? 1 : 2,
      body,
    });
    totalBytes += LAYER_HEADER_BYTES + body.length;
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out[0] = 0x4c; // 'L'
  out[1] = 0x52; // 'R'
  out[2] = 0x50; // 'P'
  out[3] = 0x31; // '1'
  view.setUint8(4, pack.version);
  view.setUint8(5, pack.flags & 0xff);
  view.setUint16(6, Math.max(0, Math.min(0xffff, Math.round(pack.bufferM))), true);
  view.setInt32(8, pack.bounds.originLatE5 | 0, true);
  view.setInt32(12, pack.bounds.originLonE5 | 0, true);
  view.setUint32(16, pack.bounds.extentLatE5 >>> 0, true);
  view.setUint32(20, pack.bounds.extentLonE5 >>> 0, true);
  out.set(routeHashBytes, 24);
  out.set(tilesetHashBytes, 32);
  view.setUint8(40, encodedLayers.length);

  let offset = HEADER_BYTES;
  for (const layer of encodedLayers) {
    view.setUint8(offset, layer.classCode);
    view.setUint8(offset + 1, layer.lod);
    view.setUint8(offset + 2, layer.geometryCode);
    view.setUint32(offset + 3, layer.body.length >>> 0, true);
    offset += LAYER_HEADER_BYTES;
    out.set(layer.body, offset);
    offset += layer.body.length;
  }

  return out;
};

interface ReadCursor {
  pos: number;
}

const readVarint = (bytes: Uint8Array, cursor: ReadCursor, end: number): number | null => {
  let result = 0;
  let shift = 0;
  for (let count = 0; count < 5; count += 1) {
    if (cursor.pos >= end) {
      return null;
    }
    const byte = bytes[cursor.pos] ?? 0;
    cursor.pos += 1;
    if (count === 4 && byte > 0x0f) {
      return null;
    }
    result = (result | ((byte & 0x7f) << shift)) >>> 0;
    if ((byte & 0x80) === 0) {
      return result;
    }
    shift += 7;
  }
  return null;
};

const readZigZagVarint = (bytes: Uint8Array, cursor: ReadCursor, end: number): number | null => {
  const raw = readVarint(bytes, cursor, end);
  if (raw === null) {
    return null;
  }
  return (raw >>> 1) ^ -(raw & 1);
};

interface DecodeBudget {
  features: number;
  points: number;
}

const decodePointSequence = (
  bytes: Uint8Array,
  cursor: ReadCursor,
  end: number,
  pointCount: number,
  startLatE5: number,
  startLonE5: number,
  budget: DecodeBudget,
): {
  readonly points: ReadonlyArray<GeoPoint>;
  readonly lastLatE5: number;
  readonly lastLonE5: number;
} | null => {
  budget.points += pointCount;
  if (budget.points > ROUTE_PACK_MAX_POINTS) {
    return null;
  }
  const points: Array<GeoPoint> = [];
  let latE5 = startLatE5;
  let lonE5 = startLonE5;
  for (let p = 0; p < pointCount; p += 1) {
    const dLat = readZigZagVarint(bytes, cursor, end);
    const dLon = readZigZagVarint(bytes, cursor, end);
    if (dLat === null || dLon === null) {
      return null;
    }
    latE5 += dLat;
    lonE5 += dLon;
    points.push({
      lat: latE5 / ROUTE_PACK_COORD_SCALE,
      lon: lonE5 / ROUTE_PACK_COORD_SCALE,
    });
  }
  return { points, lastLatE5: latE5, lastLonE5: lonE5 };
};

const decodeLineFeatures = (
  bytes: Uint8Array,
  cursor: ReadCursor,
  end: number,
  featureCount: number,
  originLatE5: number,
  originLonE5: number,
  budget: DecodeBudget,
): ReadonlyArray<ReadonlyArray<GeoPoint>> | null => {
  const features: Array<ReadonlyArray<GeoPoint>> = [];
  for (let f = 0; f < featureCount; f += 1) {
    const pointCount = readVarint(bytes, cursor, end);
    if (pointCount === null || pointCount < 2) {
      return null;
    }
    const seq = decodePointSequence(
      bytes,
      cursor,
      end,
      pointCount,
      originLatE5,
      originLonE5,
      budget,
    );
    if (seq === null) {
      return null;
    }
    features.push(seq.points);
  }
  return cursor.pos === end ? features : null;
};

const decodePolygonFeatures = (
  bytes: Uint8Array,
  cursor: ReadCursor,
  end: number,
  featureCount: number,
  originLatE5: number,
  originLonE5: number,
  budget: DecodeBudget,
): ReadonlyArray<ReadonlyArray<ReadonlyArray<GeoPoint>>> | null => {
  const features: Array<ReadonlyArray<ReadonlyArray<GeoPoint>>> = [];
  for (let f = 0; f < featureCount; f += 1) {
    const ringCount = readVarint(bytes, cursor, end);
    if (ringCount === null || ringCount < 1) {
      return null;
    }
    const rings: Array<ReadonlyArray<GeoPoint>> = [];
    let latE5 = originLatE5;
    let lonE5 = originLonE5;
    for (let r = 0; r < ringCount; r += 1) {
      const pointCount = readVarint(bytes, cursor, end);
      if (pointCount === null || pointCount < 3) {
        return null;
      }
      const seq = decodePointSequence(bytes, cursor, end, pointCount, latE5, lonE5, budget);
      if (seq === null) {
        return null;
      }
      latE5 = seq.lastLatE5;
      lonE5 = seq.lastLonE5;
      rings.push(seq.points);
    }
    features.push(rings);
  }
  return cursor.pos === end ? features : null;
};

const decodeOneLayer = (
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  originLatE5: number,
  originLonE5: number,
  budget: DecodeBudget,
): { readonly layer: RoutePackLayer | null; readonly nextOffset: number } | null => {
  if (offset + LAYER_HEADER_BYTES > bytes.length) {
    return null;
  }
  const classCode = view.getUint8(offset);
  const lodByte = view.getUint8(offset + 1);
  const geometryCode = view.getUint8(offset + 2);
  const byteLength = view.getUint32(offset + 3, true);
  const bodyStart = offset + LAYER_HEADER_BYTES;
  const layerEnd = bodyStart + byteLength;
  if (layerEnd > bytes.length) {
    return null;
  }

  const kind = CODE_TO_CLASS.get(classCode);
  const lod: RoutePackLod | null = lodByte === 0 ? 0 : lodByte === 1 ? 1 : null;
  if (kind === undefined || lod === null) {
    return { layer: null, nextOffset: layerEnd };
  }
  if (geometryCode !== CLASS_GEOMETRY_CODE[kind]) {
    return null;
  }

  const cursor: ReadCursor = { pos: bodyStart };
  const featureCount = readVarint(bytes, cursor, layerEnd);
  if (featureCount === null) {
    return null;
  }
  budget.features += featureCount;
  if (budget.features > ROUTE_PACK_MAX_FEATURES) {
    return null;
  }

  if (geometryCode === 1) {
    const features = decodeLineFeatures(
      bytes,
      cursor,
      layerEnd,
      featureCount,
      originLatE5,
      originLonE5,
      budget,
    );
    return features === null
      ? null
      : { layer: { kind, lod, geometry: "line", features }, nextOffset: layerEnd };
  }

  const features = decodePolygonFeatures(
    bytes,
    cursor,
    layerEnd,
    featureCount,
    originLatE5,
    originLonE5,
    budget,
  );
  return features === null
    ? null
    : { layer: { kind, lod, geometry: "polygon", features }, nextOffset: layerEnd };
};

/**
 * Decodes an `LRP1` binary pack. Returns `null` on bad magic, unknown version,
 * truncated bytes, or exceeded feature/point limits. Layers with an unknown
 * `class` or `lod` are skipped using their `byteLength`.
 */
export const decodeRoutePack = (bytes: Uint8Array): RoutePack | null => {
  if (
    bytes.length < HEADER_BYTES ||
    bytes[0] !== 0x4c ||
    bytes[1] !== 0x52 ||
    bytes[2] !== 0x50 ||
    bytes[3] !== 0x31
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(4);
  if (version !== ROUTE_PACK_FORMAT_VERSION) {
    return null;
  }
  const flags = view.getUint8(5);
  const bufferM = view.getUint16(6, true);
  const originLatE5 = view.getInt32(8, true);
  const originLonE5 = view.getInt32(12, true);
  const extentLatE5 = view.getUint32(16, true);
  const extentLonE5 = view.getUint32(20, true);
  const routeHash = bytesToHex(bytes, 24, 8);
  const tilesetHash = bytesToHex(bytes, 32, 8);
  const layerCount = view.getUint8(40);

  const layers: Array<RoutePackLayer> = [];
  const budget: DecodeBudget = { features: 0, points: 0 };
  let offset = HEADER_BYTES;

  for (let i = 0; i < layerCount; i += 1) {
    const decoded = decodeOneLayer(bytes, view, offset, originLatE5, originLonE5, budget);
    if (decoded === null) {
      return null;
    }
    if (decoded.layer !== null) {
      layers.push(decoded.layer);
    }
    offset = decoded.nextOffset;
  }

  return offset === bytes.length
    ? {
        version,
        flags,
        bufferM,
        bounds: { originLatE5, originLonE5, extentLatE5, extentLonE5 },
        routeHash,
        tilesetHash,
        layers,
      }
    : null;
};

/**
 * The area of a closed polygon ring (without repeated last point) in square
 * metres, measured on an equirectangular projection around its first vertex.
 */
export const ringAreaM2 = (ring: ReadonlyArray<GeoPoint>): number => {
  const origin = ring[0];
  if (origin === undefined || ring.length < 3) {
    return 0;
  }
  const radPerDeg = Math.PI / 180;
  const scaleY = EARTH_RADIUS_M * radPerDeg;
  const scaleX = scaleY * Math.cos(origin.lat * radPerDeg);
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a !== undefined && b !== undefined) {
      const ax = (a.lon - origin.lon) * scaleX;
      const ay = (a.lat - origin.lat) * scaleY;
      const bx = (b.lon - origin.lon) * scaleX;
      const by = (b.lat - origin.lat) * scaleY;
      sum += ax * by - bx * ay;
    }
  }
  return Math.abs(sum) * 0.5;
};

/**
 * Simplifies an open polygon ring (without repeated last point) by
 * Ramer-Douglas-Peucker. Returns an empty array if fewer than 3 vertices remain.
 */
export const simplifyRing = (
  ring: ReadonlyArray<GeoPoint>,
  toleranceM: number,
): ReadonlyArray<GeoPoint> => {
  const first = ring[0];
  if (first === undefined || ring.length < 3) {
    return [];
  }
  const closed: Array<GeoPoint> = [...ring, first];
  const simplified = simplifyPolyline(closed, toleranceM);
  const open = simplified.slice(0, -1);
  return open.length >= 3 ? open : [];
};

const visitPoints = (points: ReadonlyArray<GeoPoint>, visit: (pt: GeoPoint) => void): void => {
  for (const pt of points) {
    visit(pt);
  }
};

const visitLayerPoints = (layer: RoutePackLayer, visit: (pt: GeoPoint) => void): void => {
  if (layer.geometry === "line") {
    for (const line of layer.features) {
      visitPoints(line, visit);
    }
    return;
  }
  for (const polygon of layer.features) {
    for (const ring of polygon) {
      visitPoints(ring, visit);
    }
  }
};

/**
 * Computes the 1e-5 degree bounding box covering all points in `layers`, or
 * falls back to `fallbackPoints` when `layers` has no points.
 */
export const routePackBoundsE5 = (
  layers: ReadonlyArray<RoutePackLayer>,
  fallbackPoints: ReadonlyArray<GeoPoint> = [],
): RoutePackBoundsE5 => {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  const visit = (point: GeoPoint): void => {
    const lat = toE5(point.lat);
    const lon = toE5(point.lon);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  };

  for (const layer of layers) {
    visitLayerPoints(layer, visit);
  }
  if (!Number.isFinite(minLat)) {
    visitPoints(fallbackPoints, visit);
  }
  if (!Number.isFinite(minLat)) {
    return { originLatE5: 0, originLonE5: 0, extentLatE5: 0, extentLonE5: 0 };
  }
  return {
    originLatE5: minLat,
    originLonE5: minLon,
    extentLatE5: Math.max(0, maxLat - minLat),
    extentLonE5: Math.max(0, maxLon - minLon),
  };
};
