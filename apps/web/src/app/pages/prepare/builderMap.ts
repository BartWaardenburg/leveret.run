/** The map data of the route builder: the drawn line, its marks and the waypoints. */
import { cumulativeDistancesM, decodePolyline, type GeoPoint } from "@leveret/models/Route";
import { distanceMarks } from "@leveret/ui/geometry/route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { type MapData, routeMapData } from "../../map/mapData.ts";
import type { BuilderState, DrawnLine } from "./builderState.ts";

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

/**
 * The map of the builder: the route line, the legs next to the selected
 * waypoint, the start, the finish, a pin at each whole kilometre or mile, and the waypoints.
 */
export const builderMapData = (
  { draft, selectedId }: BuilderState,
  line: DrawnLine | null,
  unit: DistanceUnit,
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
  return {
    lines: [...base.lines, ...(line === null ? [] : selectedLines(points, line, selectedId))],
    marks: [...pins, ...base.marks],
    waypoints: Arr.map(draft.waypoints, (waypoint) => ({
      id: waypoint.id,
      lon: waypoint.lon,
      lat: waypoint.lat,
      selected: waypoint.id === selectedId,
    })),
    bounds: base.bounds ?? boundsOf(draft.waypoints),
  };
};
