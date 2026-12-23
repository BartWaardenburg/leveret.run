/**
 * Route geometry shared by the API and the web: the distance between
 * positions, the encoded polyline codec, the climb rule, line
 * simplification, the elevation profile, the shape of a route, and the
 * direct router (docs/architecture/decisions/0007-maps-and-routes.md).
 */

/** A position in degrees. */
export interface GeoPoint {
  readonly lat: number;
  readonly lon: number;
}

/** A position in degrees with its elevation in metres, or `null` when it is not known. */
export interface ElevatedPoint extends GeoPoint {
  readonly ele: number | null;
}

/** One sample of an elevation profile: the distance from the start and the elevation, in metres. */
export interface ProfileSample {
  readonly distanceM: number;
  readonly elevationM: number;
}

/** An elevation profile as two columns of the same length, in metres. */
export interface ElevationColumns {
  readonly distanceM: ReadonlyArray<number>;
  readonly elevationM: ReadonlyArray<number>;
}

/** The geometric topology of a route. */
export type RouteShapeKind = "loop" | "out_and_back" | "point_to_point";

/** One leg of a joined line: its length and the indexes of its first and last point. */
export interface RouteLegSpan {
  readonly distanceM: number;
  readonly startIndex: number;
  readonly endIndex: number;
}

/** A line through waypoints: the joined points, one span per leg, and the length. */
export interface DirectRouteResult {
  readonly points: ReadonlyArray<ElevatedPoint>;
  readonly legs: ReadonlyArray<RouteLegSpan>;
  readonly distanceM: number;
}

/** The mean radius of the earth, in metres. */
export const EARTH_RADIUS_M = 6_371_000;

/** The smallest climb that counts toward the elevation gain, in metres. */
export const CLIMB_THRESHOLD_M = 3;

/** The largest distance of a point to the simplified line, in metres. */
export const WATCH_TOLERANCE_M = 2.5;

/** A finish closer to the start than this share of the distance closes a loop. */
const CLOSED_SHARE = 0.03;

/** The closest finish to the start that always closes a loop, in metres. */
const CLOSED_MIN_M = 150;

/** The mean gap of an out-and-back between the way out and the way back, in metres. */
const RETRACE_MAX_M = 80;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** A value rounded to one decimal. */
const tenths = (value: number): number => Math.round(value * 10) / 10;

/** The great-circle distance between two positions, in metres, on a sphere of `radiusM`. */
export const haversineM = (a: GeoPoint, b: GeoPoint, radiusM = EARTH_RADIUS_M): number => {
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusM * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** The distance along a line at each of its points, in metres from the first point. */
export const cumulativeDistancesM = (points: ReadonlyArray<GeoPoint>): ReadonlyArray<number> => {
  const along: Array<number> = [];
  let total = 0;
  let previous: GeoPoint | null = null;
  for (const point of points) {
    total += previous === null ? 0 : haversineM(previous, point);
    along.push(total);
    previous = point;
  }
  return along;
};

/** The length of a line, in metres. */
export const pathDistanceM = (points: ReadonlyArray<GeoPoint>): number => {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (previous !== undefined && current !== undefined) {
      total += haversineM(previous, current);
    }
  }
  return total;
};

/** One signed value of the encoded polyline format. */
const encodeValue = (value: number): string => {
  let rest = value < 0 ? ~(value << 1) : value << 1;
  let text = "";
  while (rest >= 0x20) {
    text += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
    rest >>= 5;
  }
  return text + String.fromCharCode(rest + 63);
};

/**
 * Positions as an encoded polyline. Precision 5 is the format of most map
 * services and of the stored routes. Precision 6 is the Valhalla shape.
 */
export const encodePolyline = (points: ReadonlyArray<GeoPoint>, precision = 5): string => {
  const factor = 10 ** precision;
  let lat = 0;
  let lon = 0;
  let text = "";
  for (const point of points) {
    const nextLat = Math.round(point.lat * factor);
    const nextLon = Math.round(point.lon * factor);
    text += encodeValue(nextLat - lat) + encodeValue(nextLon - lon);
    lat = nextLat;
    lon = nextLon;
  }
  return text;
};

/** The value of each character of the encoded polyline format: 0 to 63. */
const POLYLINE_DIGITS: ReadonlyMap<string, number> = new Map(
  Array.from({ length: 64 }, (_, value): readonly [string, number] => [
    String.fromCharCode(value + 63),
    value,
  ]),
);

/**
 * The signed value that starts at `start` in the digits of a polyline, and
 * the index after it, or `null` when the value is cut or holds a character
 * outside the format.
 */
const readValue = (
  digits: ReadonlyArray<number>,
  start: number,
): { readonly value: number; readonly next: number } | null => {
  let result = 0;
  let shift = 0;
  for (let index = start; index < digits.length; index += 1) {
    const digit = digits[index] ?? -1;
    if (digit < 0) {
      return null;
    }
    result |= (digit & 0x1f) << shift;
    shift += 5;
    if (digit < 0x20) {
      return { value: result & 1 ? ~(result >> 1) : result >> 1, next: index + 1 };
    }
  }
  return null;
};

/**
 * The values of an encoded polyline, in order, and whether the values
 * hold every character of the text. A cut value at the end is dropped,
 * and a character outside the format ends the text.
 */
const decodeValues = (
  text: string,
): { readonly values: ReadonlyArray<number>; readonly complete: boolean } => {
  const digits: Array<number> = [];
  for (const character of text) {
    digits.push(POLYLINE_DIGITS.get(character) ?? -1);
  }
  const values: Array<number> = [];
  let end = 0;
  let read = readValue(digits, 0);
  while (read !== null) {
    values.push(read.value);
    end = read.next;
    read = readValue(digits, read.next);
  }
  return { values, complete: end === digits.length };
};

/**
 * Tells if a text is a whole encoded polyline: only characters of the
 * format, no cut value at the end, and a longitude for each latitude.
 */
export const isEncodedPolyline = (text: string): boolean => {
  const { values, complete } = decodeValues(text);
  return complete && values.length % 2 === 0;
};

/** The positions of an encoded polyline. Text that is not a polyline gives fewer or no points. */
export const decodePolyline = (text: string, precision = 5): ReadonlyArray<GeoPoint> => {
  const factor = 10 ** precision;
  const { values } = decodeValues(text);
  const points: Array<GeoPoint> = [];
  let lat = 0;
  let lon = 0;
  for (let index = 0; index + 1 < values.length; index += 2) {
    lat += values[index] ?? 0;
    lon += values[index + 1] ?? 0;
    points.push({ lat: lat / factor, lon: lon / factor });
  }
  return points;
};

/**
 * The elevation gain of a line, in metres. A climb counts once it passes
 * `thresholdM` above the last low point, so GPS noise adds nothing. A
 * `null` elevation is skipped.
 */
export const elevationGainM = (
  elevations: ReadonlyArray<number | null>,
  thresholdM = CLIMB_THRESHOLD_M,
): number => {
  let gain = 0;
  let base: number | null = null;
  for (const ele of elevations) {
    if (ele === null) {
      continue;
    }
    if (base === null || ele < base) {
      base = ele;
    } else if (ele - base >= thresholdM) {
      gain += ele - base;
      base = ele;
    }
  }
  return gain;
};

/** The elevation loss of a line, in metres: the climb rule of `elevationGainM` downhill. */
export const elevationLossM = (
  elevations: ReadonlyArray<number | null>,
  thresholdM = CLIMB_THRESHOLD_M,
): number => {
  const mirrored: Array<number | null> = [];
  for (const ele of elevations) {
    mirrored.push(ele === null ? null : -ele);
  }
  return elevationGainM(mirrored, thresholdM);
};

/** The point at a share of the line, by index. */
const pointAt = <P extends GeoPoint>(points: ReadonlyArray<P>, share: number): P | undefined =>
  points[Math.round(share * (points.length - 1))];

/** The mean gap between the way out and the way back, in metres. */
const retraceGapM = (points: ReadonlyArray<GeoPoint>): number => {
  const shares = [0.1, 0.2, 0.3, 0.4];
  let total = 0;
  for (const share of shares) {
    const out = pointAt(points, share);
    const back = pointAt(points, 1 - share);
    total += out === undefined || back === undefined ? Infinity : haversineM(out, back);
  }
  return total / shares.length;
};

/**
 * The shape of a line: a point-to-point route ends away from its start. A
 * closed route is an out-and-back when the way back retraces the way out,
 * and a loop otherwise.
 */
export const routeShape = (points: ReadonlyArray<GeoPoint>, distanceM: number): RouteShapeKind => {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) {
    return "point_to_point";
  }
  const closed = haversineM(first, last) <= Math.max(CLOSED_MIN_M, distanceM * CLOSED_SHARE);
  if (!closed) {
    return "point_to_point";
  }
  return retraceGapM(points) <= RETRACE_MAX_M ? "out_and_back" : "loop";
};

/** A position in metres on a local flat projection. */
interface PlanePoint {
  readonly x: number;
  readonly y: number;
}

/** The distance of a point to the segment from `a` to `b` on the plane, in metres. */
const segmentDistanceM = (point: PlanePoint, a: PlanePoint, b: PlanePoint): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const share =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (a.x + share * dx), point.y - (a.y + share * dy));
};

/** The points of a line in metres on an equirectangular projection around `origin`. */
const toPlane = (points: ReadonlyArray<GeoPoint>, origin: GeoPoint): ReadonlyArray<PlanePoint> => {
  const cosLat = Math.cos(radians(origin.lat));
  const plane: Array<PlanePoint> = [];
  for (const point of points) {
    plane.push({
      x: EARTH_RADIUS_M * radians(point.lon - origin.lon) * cosLat,
      y: EARTH_RADIUS_M * radians(point.lat - origin.lat),
    });
  }
  return plane;
};

/** The nearest segment of a line to a point: its index and the distance in metres. */
export interface NearestSegment {
  /** The index of the first point of the segment. */
  readonly index: number;
  readonly distanceM: number;
}

/**
 * The segment of `path` that lies nearest to `point`, measured on an
 * equirectangular projection around the point, or `null` for a path with
 * fewer than two points.
 */
export const nearestSegment = (
  point: GeoPoint,
  path: ReadonlyArray<GeoPoint>,
): NearestSegment | null => {
  const plane = toPlane(path, point);
  const origin = { x: 0, y: 0 };
  let nearest: NearestSegment | null = null;
  for (let index = 1; index < plane.length; index += 1) {
    const a = plane[index - 1];
    const b = plane[index];
    if (a !== undefined && b !== undefined) {
      const distanceM = segmentDistanceM(origin, a, b);
      if (nearest === null || distanceM < nearest.distanceM) {
        nearest = { index: index - 1, distanceM };
      }
    }
  }
  return nearest;
};

/** The point `eastM` metres east and `northM` metres north of `point`. */
export const offsetPoint = (point: GeoPoint, eastM: number, northM: number): GeoPoint => {
  const metresPerDegree = (EARTH_RADIUS_M * Math.PI) / 180;
  const cosLat = Math.max(1e-9, Math.cos(radians(point.lat)));
  return {
    lat: point.lat + northM / metresPerDegree,
    lon: point.lon + eastM / (metresPerDegree * cosLat),
  };
};

/**
 * The index of the point between `first` and `last` that lies farthest
 * from the segment between them, or -1 when no point lies farther than
 * `toleranceM`.
 */
const farthestIndex = (
  plane: ReadonlyArray<PlanePoint>,
  first: number,
  last: number,
  toleranceM: number,
): number => {
  const a = plane[first];
  const b = plane[last];
  if (a === undefined || b === undefined) {
    return -1;
  }
  let farthest = -1;
  let farthestM = toleranceM;
  for (let index = first + 1; index < last; index += 1) {
    const point = plane[index];
    const distance = point === undefined ? 0 : segmentDistanceM(point, a, b);
    if (distance > farthestM) {
      farthest = index;
      farthestM = distance;
    }
  }
  return farthest;
};

/**
 * The number of splits in a row at the farthest point. A route of 40,000
 * points needs fewer than 30.
 */
const MAX_SPLIT_DEPTH = 64;

/**
 * A line with fewer points by Ramer-Douglas-Peucker: no removed point lies
 * more than `toleranceM` from the simplified line. The distance is measured
 * on an equirectangular projection around the first point. The first and
 * the last point stay.
 *
 * A zigzag can give a split that removes only one point each time, and the
 * time then grows with the square of the points. After `MAX_SPLIT_DEPTH`
 * splits a part splits in the middle. The tolerance holds for each split.
 */
export const simplifyPolyline = <P extends GeoPoint>(
  points: ReadonlyArray<P>,
  toleranceM = WATCH_TOLERANCE_M,
): ReadonlyArray<P> => {
  const origin = points[0];
  if (origin === undefined || points.length <= 2) {
    return points;
  }
  const plane = toPlane(points, origin);
  const keep = new Set<number>([0, points.length - 1]);
  const stack: Array<readonly [number, number, number]> = [[0, points.length - 1, 0]];
  let span = stack.pop();
  while (span !== undefined) {
    const [first, last, depth] = span;
    const farthest = farthestIndex(plane, first, last, toleranceM);
    if (farthest !== -1) {
      const split = depth < MAX_SPLIT_DEPTH ? farthest : Math.floor((first + last) / 2);
      keep.add(split);
      stack.push([first, split, depth + 1], [split, last, depth + 1]);
    }
    span = stack.pop();
  }
  const kept: Array<P> = [];
  for (const [index, point] of points.entries()) {
    if (keep.has(index)) {
      kept.push(point);
    }
  }
  return kept;
};

/** A simplified line and the largest distance of a source point to it, in metres. */
export interface LimitedLine<P extends GeoPoint> {
  readonly points: ReadonlyArray<P>;
  readonly toleranceM: number;
}

/** The factor between two tolerances of `simplifyToLimit`. */
const TOLERANCE_STEP = 1.5;

/** The smallest tolerance after the first one, so the tolerance also grows from zero. */
const MIN_GROWN_TOLERANCE_M = 0.1;

/**
 * A line with at most `maxPoints` points, and never fewer than its two ends.
 * The tolerance starts at `toleranceM` and grows in steps until the line
 * fits. Each step starts from the source, so the final tolerance holds for
 * each source point. A tolerance that is not above zero counts as zero.
 */
export const simplifyToLimit = <P extends GeoPoint>(
  points: ReadonlyArray<P>,
  maxPoints: number,
  toleranceM = WATCH_TOLERANCE_M,
): LimitedLine<P> => {
  const limit = maxPoints > 2 ? maxPoints : 2;
  let tolerance = toleranceM > 0 ? toleranceM : 0;
  let line = simplifyPolyline(points, tolerance);
  while (line.length > limit) {
    tolerance = Math.max(tolerance * TOLERANCE_STEP, MIN_GROWN_TOLERANCE_M);
    line = simplifyPolyline(points, tolerance);
  }
  return { points: line, toleranceM: tolerance };
};

/** The profile samples of a line: the distance along it at each point with a known elevation. */
export const elevationSamples = (
  points: ReadonlyArray<ElevatedPoint>,
): ReadonlyArray<ProfileSample> => {
  const along = cumulativeDistancesM(points);
  const samples: Array<ProfileSample> = [];
  for (const [index, point] of points.entries()) {
    const distanceM = along[index];
    if (point.ele !== null && Number.isFinite(point.ele) && distanceM !== undefined) {
      samples.push({ distanceM, elevationM: point.ele });
    }
  }
  return samples;
};

/** The elevation at `distanceM`, by linear interpolation between the samples around it. */
const elevationAt = (
  samples: ReadonlyArray<ProfileSample>,
  distanceM: number,
  from: number,
): { readonly elevationM: number; readonly index: number } => {
  let index = from;
  while (index + 1 < samples.length && (samples[index + 1]?.distanceM ?? Number.NaN) <= distanceM) {
    index += 1;
  }
  const before = samples[index];
  const after = samples[index + 1];
  if (before === undefined) {
    return { elevationM: 0, index };
  }
  if (after === undefined || distanceM <= before.distanceM) {
    return { elevationM: before.elevationM, index };
  }
  const share = (distanceM - before.distanceM) / (after.distanceM - before.distanceM);
  return { elevationM: before.elevationM + (after.elevationM - before.elevationM) * share, index };
};

/**
 * An elevation profile at a fixed step from the first to the last sample,
 * with linear interpolation, both columns rounded to 0.1 m. A long line
 * gets a larger step, so the profile holds at most `maxPoints` samples.
 * The last sample is always at the end of the line.
 */
export const resampleProfile = (
  samples: ReadonlyArray<ProfileSample>,
  stepM = 30,
  maxPoints = 600,
): ElevationColumns => {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined) {
    return { distanceM: [], elevationM: [] };
  }
  const start = first.distanceM;
  const span = Math.max(0, last.distanceM - start);
  const step = Math.max(stepM, span / Math.max(1, maxPoints - 1));
  const count = Math.min(maxPoints, Math.max(1, Math.ceil(span / step - 1e-9) + 1));
  const distances: Array<number> = [];
  const elevations: Array<number> = [];
  let from = 0;
  for (let index = 0; index < count; index += 1) {
    const at = index === count - 1 ? start + span : start + index * step;
    const found = elevationAt(samples, at, from);
    from = found.index;
    distances.push(tenths(at - start));
    elevations.push(tenths(found.elevationM));
  }
  return { distanceM: distances, elevationM: elevations };
};

/**
 * The elevation of each point of a line from a profile of the same line:
 * the profile value at the distance of the point along the line, by linear
 * interpolation. A profile without samples gives `null` for each point.
 */
export const elevationsAlong = (
  points: ReadonlyArray<GeoPoint>,
  profile: ElevationColumns,
): ReadonlyArray<number | null> => {
  const samples: Array<ProfileSample> = [];
  for (const [index, distanceM] of profile.distanceM.entries()) {
    const elevationM = profile.elevationM[index];
    if (elevationM !== undefined) {
      samples.push({ distanceM, elevationM });
    }
  }
  const elevations: Array<number | null> = [];
  let from = 0;
  for (const distanceM of cumulativeDistancesM(points)) {
    if (samples.length === 0) {
      elevations.push(null);
    } else {
      const found = elevationAt(samples, distanceM, from);
      from = found.index;
      elevations.push(tenths(found.elevationM));
    }
  }
  return elevations;
};

/**
 * A deterministic elevation in metres for a position without terrain data.
 * It drives the full profile path in tests and in a stack without a
 * router, and the API marks it `synthetic` so no client takes it as terrain.
 */
export const syntheticElevationM = (lat: number, lon: number): number =>
  tenths(12 + 6 * Math.sin(lat * 900) + 4 * Math.cos(lon * 700));

/** A longitude difference in the range -180 to 180, so a leg takes the short way round. */
const shortLonDelta = (from: number, to: number): number => {
  const delta = to - from;
  if (delta > 180) {
    return delta - 360;
  }
  return delta < -180 ? delta + 360 : delta;
};

/** A longitude in the range -180 to 180. */
const wrapLon = (lon: number): number => {
  if (lon > 180) {
    return lon - 360;
  }
  return lon < -180 ? lon + 360 : lon;
};

/**
 * The points of one straight leg, a point at least every `stepM`, with
 * both ends. A leg over the antimeridian crosses it, and does not go
 * round the globe the other way.
 */
const straightLeg = (a: GeoPoint, b: GeoPoint, stepM: number): ReadonlyArray<GeoPoint> => {
  const parts = Math.max(1, Math.ceil(haversineM(a, b) / stepM));
  const dLon = shortLonDelta(a.lon, b.lon);
  const points: Array<GeoPoint> = [];
  for (let index = 0; index < parts; index += 1) {
    const share = index / parts;
    points.push({
      lat: a.lat + (b.lat - a.lat) * share,
      lon: wrapLon(a.lon + dLon * share),
    });
  }
  points.push({ lat: b.lat, lon: b.lon });
  return points;
};

/**
 * The direct line through waypoints: each leg a straight line with a point
 * every `stepM`, joined without a duplicate point at each joint, with the
 * synthetic elevation at each point.
 */
export const directRoute = (waypoints: ReadonlyArray<GeoPoint>, stepM = 50): DirectRouteResult => {
  const points: Array<ElevatedPoint> = [];
  const legs: Array<RouteLegSpan> = [];
  const add = (point: GeoPoint): void => {
    points.push({ lat: point.lat, lon: point.lon, ele: syntheticElevationM(point.lat, point.lon) });
  };
  const first = waypoints[0];
  if (first !== undefined) {
    add(first);
  }
  let distanceM = 0;
  for (let index = 1; index < waypoints.length; index += 1) {
    const a = waypoints[index - 1];
    const b = waypoints[index];
    if (a === undefined || b === undefined) {
      continue;
    }
    const startIndex = points.length - 1;
    const leg = straightLeg(a, b, Math.max(1, stepM));
    for (const point of leg.slice(1)) {
      add(point);
    }
    const legM = haversineM(a, b);
    distanceM += legM;
    legs.push({ distanceM: legM, startIndex, endIndex: points.length - 1 });
  }
  return { points, legs, distanceM };
};
