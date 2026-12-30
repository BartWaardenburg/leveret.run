/** The map data of the route builder: the drawn line, its marks and the waypoints. */
import { cumulativeDistancesM, decodePolyline, type GeoPoint } from "@leveret/models/Route";
import { distanceMarks } from "@leveret/ui/geometry/route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { type MapData, routeMapData } from "../../map/mapData.ts";
import { type BuilderState, type DrawnLine, passesOf } from "./builderState.ts";
import { gradeRuns } from "./gradeBands.ts";

/** The positions of a list of points as `[lon, lat]`. */
const positions = (points: ReadonlyArray<GeoPoint>): ReadonlyArray<readonly [number, number]> =>
  Arr.map(points, (point) => [point.lon, point.lat]);

/** The west, south, east and north edges of points, or `null` without one. */
export const boundsOf = (points: ReadonlyArray<GeoPoint>): MapData["bounds"] =>
  points.length === 0
    ? null
    : [
        Math.min(...Arr.map(points, (point) => point.lon)),
        Math.min(...Arr.map(points, (point) => point.lat)),
        Math.max(...Arr.map(points, (point) => point.lon)),
        Math.max(...Arr.map(points, (point) => point.lat)),
      ];

/** The legs of a line next to the selected waypoint, as `selected` lines. `points` are the points of the line. */
const selectedLines = (
  points: ReadonlyArray<GeoPoint>,
  { draft, route }: DrawnLine,
  selectedId: string | null,
): MapData["lines"] => {
  const index = Arr.findFirstIndex(draft.waypoints, ({ id }) => id === selectedId);
  const legs = Option.isNone(index)
    ? []
    : Arr.filter(
        [route.legs[index.value - 1], route.legs[index.value]],
        (leg) => leg !== undefined,
      );
  return Arr.map(legs, (leg) => ({
    role: "selected" as const,
    tone: "route" as const,
    coordinates: positions(points.slice(leg.startIndex, leg.endIndex + 1)),
  }));
};

/** The place at the distance of each profile sample. Both are scaled to the same total length. */
const profileTrack = (
  points: ReadonlyArray<GeoPoint>,
  distanceM: ReadonlyArray<number>,
): MapData["track"] => {
  const along = cumulativeDistancesM(points);
  const outline = along[along.length - 1] ?? 0;
  const total = distanceM[distanceM.length - 1] ?? 0;
  if (outline <= 0 || total <= 0) {
    return [];
  }
  let leg = 1;
  return Arr.flatMap(distanceM, (distance, index) => {
    const target = (distance / total) * outline;
    while (leg < along.length - 1 && (along[leg] ?? 0) < target) {
      leg += 1;
    }
    const from = points[leg - 1];
    const to = points[leg];
    const start = along[leg - 1] ?? 0;
    const length = (along[leg] ?? 0) - start;
    if (from === undefined || to === undefined) {
      return [];
    }
    const share = length > 0 ? Math.min(1, Math.max(0, (target - start) / length)) : 0;
    return [
      {
        index,
        lat: from.lat + (to.lat - from.lat) * share,
        lon: from.lon + (to.lon - from.lon) * share,
      },
    ];
  });
};

/**
 * The line in the colours of its grade: one part for each band of the
 * profile. A part starts at the place where the part before it ends.
 */
const gradeLines = (
  points: ReadonlyArray<GeoPoint>,
  profile: DrawnLine["route"]["elevation"],
  track: MapData["track"],
): MapData["lines"] => {
  const along = cumulativeDistancesM(points);
  const total = profile.distanceM[profile.distanceM.length - 1] ?? 0;
  const scale = total > 0 ? (along[along.length - 1] ?? 0) / total : 0;
  let next = 0;
  return Arr.flatMap(gradeRuns(profile), ({ color, from, to }) => {
    const start = track[from];
    const end = track[to];
    if (start === undefined || end === undefined) {
      return [];
    }
    const startM = (profile.distanceM[from] ?? 0) * scale;
    const endM = (profile.distanceM[to] ?? 0) * scale;
    while ((along[next] ?? Infinity) <= startM) {
      next += 1;
    }
    const first = next;
    while ((along[next] ?? Infinity) < endM) {
      next += 1;
    }
    return [
      {
        role: "line" as const,
        tone: "route" as const,
        color,
        coordinates: positions([start, ...points.slice(first, next), end]),
      },
    ];
  });
};

/**
 * The legs that a drag of the line can take, each with the places of the two
 * waypoints beside it. A waypoint that moved after the answer has its new place.
 */
const dragLegs = (
  points: ReadonlyArray<GeoPoint>,
  line: DrawnLine,
  draft: BuilderState["draft"],
): NonNullable<MapData["legs"]> => {
  const passes = Arr.map(passesOf(line.draft), (pass) =>
    Option.getOrElse(
      Arr.findFirst(draft.waypoints, ({ id }) => id === pass.id),
      () => pass,
    ),
  );
  return Arr.flatMap(line.route.legs, (leg, index) => {
    const from = passes[index];
    const to = passes[index + 1];
    return from === undefined || to === undefined
      ? []
      : [
          {
            from: { lon: from.lon, lat: from.lat },
            to: { lon: to.lon, lat: to.lat },
            coordinates: positions(points.slice(leg.startIndex, leg.endIndex + 1)),
          },
        ];
  });
};

/**
 * The map of the builder: the route line, the legs next to the selected
 * waypoint, the start, the finish, a pin at each whole kilometre or mile, and the waypoints.
 * With `grade`, the line has the colours of the grade bands, also next to the selected waypoint.
 */
export const builderMapData = (
  { draft, selectedId }: BuilderState,
  line: DrawnLine | null,
  unit: DistanceUnit,
  grade: boolean,
): MapData => {
  const points = line === null ? [] : decodePolyline(line.route.polyline);
  const base = routeMapData(points);
  const pins = Arr.map(
    distanceMarks(
      Arr.map(points, (point) => ({ x: point.lon, y: point.lat })),
      cumulativeDistancesM(points),
      unit,
    ),
    (mark) => ({
      kind: "distance" as const,
      label: String(mark.distance),
      lon: mark.x,
      lat: mark.y,
    }),
  );
  const track = line === null ? [] : profileTrack(points, line.route.elevation.distanceM);
  const colored = line === null || !grade ? [] : gradeLines(points, line.route.elevation, track);
  return {
    lines:
      colored.length > 0
        ? colored
        : [...base.lines, ...(line === null ? [] : selectedLines(points, line, selectedId))],
    marks: [...pins, ...base.marks],
    waypoints: Arr.map(draft.waypoints, (waypoint) => ({
      id: waypoint.id,
      lon: waypoint.lon,
      lat: waypoint.lat,
      selected: waypoint.id === selectedId,
    })),
    track,
    legs: line === null ? [] : dragLegs(points, line, draft),
    bounds: base.bounds ?? boundsOf(draft.waypoints),
  };
};
