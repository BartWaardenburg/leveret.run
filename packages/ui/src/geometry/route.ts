/**
 * The geometry of the route card of a run review: the GPS trace as one
 * line in the tones of the workout steps, the start, finish and kilometre
 * marks (DESIGN.md: a route is one smooth line with a start mark, a finish
 * mark and kilometre marks), and the elevation profile over the distance.
 */
import * as Arr from "effect/Array";
import { clearMarks } from "./marks.ts";
import { type DistanceUnit, METRES_PER_UNIT } from "./units.ts";
import { coordinate, finiteOrNull } from "./number.ts";

/** A point of the trace in the pixels of the map. */
export interface RoutePoint {
  readonly x: number;
  readonly y: number;
}

/** The size of a drawing and the empty space on each side, in pixels. */
export interface RouteFrame {
  readonly width: number;
  readonly height: number;
  readonly padding: number;
}

/**
 * The tone of a part of the trace: `easy` outside a work step, `in`, `over`
 * and `under` for a work step against its power target, and `run` for a run
 * without steps.
 */
export type RouteTone = "easy" | "in" | "over" | "under" | "run";

/** One stroke of the trace: the samples in a row that share a tone. */
export interface RouteSegment {
  readonly tone: RouteTone;
  readonly d: string;
}

/** A mark on the trace at a whole number of the distance unit. */
export interface DistanceMark {
  readonly distance: number;
  readonly x: number;
  readonly y: number;
}

/** The whole map: the strokes, the start and finish, and the distance marks. */
export interface RouteGeometry {
  readonly segments: ReadonlyArray<RouteSegment>;
  /** The path data of the planned route, or `null` without one. */
  readonly planned: string | null;
  readonly start: RoutePoint;
  readonly finish: RoutePoint;
  readonly marks: ReadonlyArray<DistanceMark>;
}

/** The fewest samples with a position that make a trace. */
export const MIN_ROUTE_POINTS = 2;

/** The shortest step between two drawn points of a stroke, in pixels. */
const MIN_STEP_PX = 1.2;

/** The most distance marks on one map. */
const MAX_DISTANCE_MARKS = 12;

/** A coordinate that is a usable latitude or longitude. */
const usable = (value: number | null | undefined, limit: number): number | null => {
  const finite = finiteOrNull(value);
  return finite !== null && Math.abs(finite) <= limit ? finite : null;
};

/**
 * Projects each GPS sample onto the map with an equirectangular projection
 * at the mean latitude, scaled with one factor on both axes and centred in
 * the frame, so the trace keeps its shape. A sample without a position is
 * `null`, so the result keeps the index of each sample. `null` for a run
 * with fewer than two positions or with all positions on one spot.
 */
export const projectRoute = (
  lat: ReadonlyArray<number | null>,
  lon: ReadonlyArray<number | null>,
  frame: RouteFrame,
): ReadonlyArray<RoutePoint | null> | null => {
  const count = Math.min(lat.length, lon.length);
  const raw: Array<{ readonly lat: number; readonly lon: number } | null> = [];
  let latSum = 0;
  let found = 0;
  for (let index = 0; index < count; index += 1) {
    const la = usable(lat[index], 90);
    const lo = usable(lon[index], 180);
    if (la === null || lo === null || (la === 0 && lo === 0)) {
      raw.push(null);
    } else {
      raw.push({ lat: la, lon: lo });
      latSum += la;
      found += 1;
    }
  }
  if (found < MIN_ROUTE_POINTS) {
    return null;
  }
  const cosine = Math.cos(((latSum / found) * Math.PI) / 180);
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of raw) {
    if (point !== null) {
      const x = point.lon * cosine;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, -point.lat);
      maxY = Math.max(maxY, -point.lat);
    }
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX <= 0 && spanY <= 0) {
    return null;
  }
  const innerWidth = Math.max(1, frame.width - 2 * frame.padding);
  const innerHeight = Math.max(1, frame.height - 2 * frame.padding);
  const scale = Math.min(
    spanX > 0 ? innerWidth / spanX : Number.POSITIVE_INFINITY,
    spanY > 0 ? innerHeight / spanY : Number.POSITIVE_INFINITY,
  );
  const offsetX = (frame.width - spanX * scale) / 2;
  const offsetY = (frame.height - spanY * scale) / 2;
  return Arr.map(raw, (point) =>
    point === null
      ? null
      : {
          x: coordinate(offsetX + (point.lon * cosine - minX) * scale),
          y: coordinate(offsetY + (-point.lat - minY) * scale),
        },
  );
};

/** The path data of a stroke through `points`, without points closer than `MIN_STEP_PX`. */
const strokePath = (points: ReadonlyArray<RoutePoint>): string => {
  const parts: Array<string> = [];
  let last: RoutePoint | null = null;
  for (const [index, point] of points.entries()) {
    const isEnd = index === points.length - 1;
    if (last === null || isEnd || Math.hypot(point.x - last.x, point.y - last.y) >= MIN_STEP_PX) {
      parts.push(`${last === null ? "M" : "L"}${point.x} ${point.y}`);
      last = point;
    }
  }
  return Arr.join(parts, "");
};

/**
 * The strokes of the trace: the samples in a row that share a tone. A new
 * stroke starts at the last point of the stroke before it, so the line has
 * no gap at a tone change. A sample without a position ends a stroke.
 */
export const routeSegments = (
  points: ReadonlyArray<RoutePoint | null>,
  tones: ReadonlyArray<RouteTone>,
): ReadonlyArray<RouteSegment> => {
  const segments: Array<RouteSegment> = [];
  let current: Array<RoutePoint> = [];
  let tone: RouteTone | null = null;
  const close = (): void => {
    if (tone !== null && current.length >= MIN_ROUTE_POINTS) {
      segments.push({ tone, d: strokePath(current) });
    }
  };
  for (const [index, point] of points.entries()) {
    const next = tones[index] ?? "run";
    if (point === null) {
      close();
      current = [];
      tone = null;
    } else if (tone === null) {
      current = [point];
      tone = next;
    } else if (next === tone) {
      current.push(point);
    } else {
      current.push(point);
      close();
      current = [point];
      tone = next;
    }
  }
  close();
  return segments;
};

/** The step between two distance marks, in the distance unit, so a map shows at most `MAX_DISTANCE_MARKS`. */
export const distanceStep = (total: number): number => {
  for (const step of [1, 2, 5, 10, 20, 50]) {
    if (total / step <= MAX_DISTANCE_MARKS) {
      return step;
    }
  }
  return 100;
};

/**
 * The distance marks of the trace: the first sample with a position at or
 * past each multiple of the step in `unit`, before the end of the route.
 */
export const distanceMarks = (
  points: ReadonlyArray<RoutePoint | null>,
  distanceM: ReadonlyArray<number | null>,
  unit: DistanceUnit,
): ReadonlyArray<DistanceMark> => {
  const metres = METRES_PER_UNIT[unit];
  let total = 0;
  for (const value of distanceM) {
    const finite = finiteOrNull(value);
    if (finite !== null && finite > total) {
      total = finite;
    }
  }
  const length = total / metres;
  const step = distanceStep(length);
  const marks: Array<DistanceMark> = [];
  let next = step;
  for (const [index, point] of points.entries()) {
    const distance = finiteOrNull(distanceM[index]);
    if (point !== null && distance !== null && next < length && distance >= next * metres) {
      marks.push({ distance: next, x: point.x, y: point.y });
      while (next * metres <= distance) {
        next += step;
      }
    }
  }
  return marks;
};

/** The space between two labels of a drawn map, in the pixels of its frame: two digits of 11 px. */
const LABEL_GAP = 18;

/** The positions of a run, and of its planned route when it has one. */
interface RouteTrace {
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly planned?: ReadonlyArray<{ readonly lat: number; readonly lon: number }> | undefined;
}

/** Projects a run and its planned route with one scale, so both lie on one map. */
const projectTrace = (
  { lat, lon, planned = [] }: RouteTrace,
  frame: RouteFrame,
): {
  readonly run: ReadonlyArray<RoutePoint | null>;
  readonly planned: ReadonlyArray<RoutePoint>;
} | null => {
  const count = Math.min(lat.length, lon.length);
  const points = projectRoute(
    [...Arr.take(lat, count), ...Arr.map(planned, (point) => point.lat)],
    [...Arr.take(lon, count), ...Arr.map(planned, (point) => point.lon)],
    frame,
  );
  return points === null
    ? null
    : {
        run: Arr.take(points, count),
        planned: Arr.filter(
          Arr.drop(points, count),
          (point): point is RoutePoint => point !== null,
        ),
      };
};

/**
 * The path data of the samples from index `from` to index `to`, both
 * included, on the same projection as the whole route, so the part lies on
 * the trace of the map. `null` when the part has fewer than two positions.
 */
export const routePart = (
  columns: RouteTrace,
  frame: RouteFrame,
  from: number,
  to: number,
): string | null => {
  const points = projectTrace(columns, frame)?.run ?? null;
  if (points === null) {
    return null;
  }
  const low = Math.max(0, Math.min(from, to));
  const high = Math.min(points.length - 1, Math.max(from, to));
  const part = Arr.filter(
    points.slice(low, high + 1),
    (point): point is RoutePoint => point !== null,
  );
  return part.length < MIN_ROUTE_POINTS ? null : strokePath(part);
};

/**
 * The route of a run on a map of `frame`, with each sample in its tone.
 * `null` for a run without a GPS trace, such as an indoor run.
 */
export const routeGeometry = (
  columns: RouteTrace & { readonly distanceM: ReadonlyArray<number | null> },
  tones: ReadonlyArray<RouteTone>,
  frame: RouteFrame,
  unit: DistanceUnit,
): RouteGeometry | null => {
  const projected = projectTrace(columns, frame);
  if (projected === null) {
    return null;
  }
  const points = projected.run;
  const placed = Arr.filter(points, (point): point is RoutePoint => point !== null);
  const start = placed[0];
  const finish = placed[placed.length - 1];
  if (start === undefined || finish === undefined || placed.length < MIN_ROUTE_POINTS) {
    return null;
  }
  return {
    segments: routeSegments(points, tones),
    planned: projected.planned.length < MIN_ROUTE_POINTS ? null : strokePath(projected.planned),
    start,
    finish,
    marks: clearMarks(distanceMarks(points, columns.distanceM, unit), LABEL_GAP),
  };
};

/** The elevation profile: the line, the area under it, the lowest and highest altitude, and the distance. */
export interface ElevationProfile {
  readonly line: string;
  readonly area: string;
  readonly minM: number;
  readonly maxM: number;
  /** The altitude at the foot of the plot. Below `minM` when the run is almost flat. */
  readonly axisMinM: number;
  /** The altitude at the top of the plot. Above `maxM` when the run is almost flat. */
  readonly axisMaxM: number;
  /** The distance of the run in `unit`. */
  readonly total: number;
  readonly unit: DistanceUnit;
}

/** The most points of an elevation profile. */
const MAX_PROFILE_POINTS = 240;

/** The smallest altitude range of the y axis, in metres, so a flat run stays flat. */
const MIN_ALTITUDE_RANGE_M = 10;

/**
 * The altitude over the distance of a run in `frame`: the mean altitude of
 * each distance bin, at most `MAX_PROFILE_POINTS` bins. `null` for a run
 * with fewer than two samples that have both a distance and an altitude.
 */
export const elevationProfile = (
  distanceM: ReadonlyArray<number | null>,
  altitudeM: ReadonlyArray<number | null>,
  frame: RouteFrame,
  unit: DistanceUnit,
): ElevationProfile | null => {
  const pairs: Array<{ readonly distance: number; readonly altitude: number }> = [];
  const count = Math.min(distanceM.length, altitudeM.length);
  for (let index = 0; index < count; index += 1) {
    const distance = finiteOrNull(distanceM[index]);
    const altitude = finiteOrNull(altitudeM[index]);
    if (distance !== null && altitude !== null && distance >= 0) {
      pairs.push({ distance, altitude });
    }
  }
  if (pairs.length < MIN_ROUTE_POINTS) {
    return null;
  }
  const total = Arr.reduce(pairs, 0, (high, pair) => Math.max(high, pair.distance));
  if (total <= 0) {
    return null;
  }
  const binCount = Math.min(MAX_PROFILE_POINTS, pairs.length);
  const sums = Array.from({ length: binCount }, () => ({ altitude: 0, count: 0 }));
  for (const pair of pairs) {
    const bin = sums[Math.min(binCount - 1, Math.floor((pair.distance / total) * binCount))];
    if (bin !== undefined) {
      bin.altitude += pair.altitude;
      bin.count += 1;
    }
  }
  const bins = Arr.flatMap(sums, (bin, index) =>
    bin.count === 0
      ? []
      : [{ share: (index + 0.5) / binCount, altitude: bin.altitude / bin.count }],
  );
  if (bins.length < MIN_ROUTE_POINTS) {
    return null;
  }
  const altitudes = Arr.map(bins, (bin) => bin.altitude);
  const low = Math.min(...altitudes);
  const high = Math.max(...altitudes);
  const middle = (low + high) / 2;
  const range = Math.max(MIN_ALTITUDE_RANGE_M, high - low);
  const minM = middle - range / 2;
  const maxM = middle + range / 2;
  const innerWidth = Math.max(1, frame.width - 2 * frame.padding);
  const innerHeight = Math.max(1, frame.height - 2 * frame.padding);
  const bottom = frame.height - frame.padding;
  const points = Arr.map(bins, (bin, index) => ({
    x: coordinate(
      frame.padding + (index === 0 ? 0 : index === bins.length - 1 ? 1 : bin.share) * innerWidth,
    ),
    y: coordinate(bottom - ((bin.altitude - minM) / (maxM - minM)) * innerHeight),
  }));
  const line = Arr.join(
    Arr.map(points, (point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`),
    "",
  );
  const first = points[0];
  const last = points[points.length - 1];
  const area =
    first === undefined || last === undefined
      ? ""
      : `${line}L${last.x} ${coordinate(bottom)}L${first.x} ${coordinate(bottom)}Z`;
  return {
    line,
    area,
    minM: Math.round(low),
    maxM: Math.round(high),
    axisMinM: Math.round(minM),
    axisMaxM: Math.round(maxM),
    total: Math.round((total / METRES_PER_UNIT[unit]) * 100) / 100,
    unit,
  };
};
