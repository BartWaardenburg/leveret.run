/**
 * Opens a saved route in the route builder: the draft of its control points,
 * and the stored line as the answer for that draft. The builder then shows
 * the saved route without a request, so it also opens while the route
 * service is down.
 */
import type { SavedRoute } from "@leveret/contract/Routes";
import {
  type RouteLeg,
  ROUTING_DOCUMENT_VERSION,
  type SnapRouteResponse,
} from "@leveret/contract/Routing";
import { decodePolyline, type GeoPoint, haversineM, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import { type BuilderState, type Draft, initialBuilder, requestWaypoints } from "./builderState.ts";

/** The most that a straight leg is longer than the straight distance: a share, and the rounding of the stored line. */
const STRAIGHT = { share: 1.001, marginM: 0.5 };

/**
 * How much farther a pass can be from its waypoint than the nearest place of
 * the line, as a share of the distance between the waypoints.
 */
const PASS_SHARE = 0.25;

/**
 * The index of the line point of each waypoint. The first waypoint has the
 * first point and the last waypoint has the last point. The others are in
 * order along the line, with the smallest sum of squared distances. The order
 * decides between the two passes of a line that uses a road twice.
 */
export const waypointIndexes = (
  waypoints: ReadonlyArray<GeoPoint>,
  line: ReadonlyArray<GeoPoint>,
): ReadonlyArray<number> => {
  const last = line.length - 1;
  /** For each waypoint and line point: the best point of the waypoint, up to that line point. */
  const choices: Array<ReadonlyArray<number>> = [];
  let costs: ReadonlyArray<number> = Arr.map(line, () => 0);
  for (const waypoint of waypoints.slice(1, -1)) {
    const choice: Array<number> = [];
    const next: Array<number> = [];
    let best = Infinity;
    let bestIndex = 0;
    for (const [index, point] of line.entries()) {
      const cost = (costs[index] ?? 0) + haversineM(waypoint, point) ** 2;
      if (cost < best) {
        best = cost;
        bestIndex = index;
      }
      choice.push(bestIndex);
      next.push(best);
    }
    choices.push(choice);
    costs = next;
  }
  const indexes = [last];
  for (const choice of Arr.reverse(choices)) {
    indexes.unshift(choice[indexes[0] ?? last] ?? last);
  }
  return [0, ...indexes];
};

/** The legs of the line between the waypoints. A straight leg is not snapped. */
const legsOf = (
  waypoints: ReadonlyArray<GeoPoint>,
  line: ReadonlyArray<GeoPoint>,
): ReadonlyArray<RouteLeg> => {
  const indexes = waypointIndexes(waypoints, line);
  return Arr.map(indexes.slice(1), (endIndex, leg) => {
    const startIndex = indexes[leg] ?? 0;
    const points = line.slice(startIndex, endIndex + 1);
    const from = points[0];
    const to = points[points.length - 1];
    const distanceM = pathDistanceM(points);
    const straightM = from === undefined || to === undefined ? 0 : haversineM(from, to);
    return {
      distanceM,
      startIndex,
      endIndex,
      snapped: distanceM > straightM * STRAIGHT.share + STRAIGHT.marginM,
    };
  });
};

/**
 * Tells if a line passes the waypoints of an out-and-back draft in order. The
 * router snaps each leg on its own, so the two passes of a waypoint can be on
 * two paths, and a straight leg ends at the waypoint itself.
 */
const goesOutAndBack = (draft: Draft, line: ReadonlyArray<GeoPoint>): boolean => {
  const passes = requestWaypoints(draft);
  const turn = passes[draft.waypoints.length - 1];
  if (turn === undefined) {
    return false;
  }
  const apartM = Math.max(...Arr.map(passes, (waypoint) => haversineM(waypoint, turn)));
  const isPassedAt = Arr.map(passes, (waypoint) => {
    const nearestM = Arr.reduce(line, Infinity, (least, point) =>
      Math.min(least, haversineM(waypoint, point)),
    );
    return (point: GeoPoint): boolean =>
      haversineM(waypoint, point) <= nearestM + apartM * PASS_SHARE;
  });
  let passed = 0;
  for (const point of line) {
    while (isPassedAt[passed]?.(point) === true) {
      passed += 1;
    }
  }
  return passed === passes.length;
};

/** The descent of a profile that ends `last - first` metres higher than it starts. */
const lossOf = (route: SavedRoute): number => {
  const elevations = route.elevation?.elevationM ?? [];
  const rise = (elevations[elevations.length - 1] ?? 0) - (elevations[0] ?? 0);
  return Math.max(0, (route.elevationGainM ?? 0) - rise);
};

/** The builder state and the answer that show a saved route as it is stored. */
export const openedRoute = (
  route: SavedRoute,
): { readonly builder: BuilderState; readonly answer: SnapRouteResponse } => {
  const line = decodePolyline(route.polyline);
  const outAndBack: Draft = {
    waypoints: Arr.map(route.controlPoints, ({ lat, lon }, index) => ({
      id: `w${index + 1}`,
      lat,
      lon,
    })),
    outAndBack: true,
    snapToPaths: true,
    preference: route.preference ?? "pedestrian",
  };
  // The builder stores the shape `out_and_back` for each route with the option on. A way back that
  // the runner drew by hand can have that shape too.
  const drawn: Draft = {
    ...outAndBack,
    outAndBack: route.shape === "out_and_back" && goesOutAndBack(outAndBack, line),
  };
  const waypoints = requestWaypoints(drawn);
  const legs = legsOf(waypoints, line);
  const snapped = Arr.some(legs, (leg) => leg.snapped);
  return {
    builder: {
      ...initialBuilder,
      draft: { ...drawn, snapToPaths: snapped },
      nextId: route.controlPoints.length + 1,
    },
    answer: {
      version: ROUTING_DOCUMENT_VERSION,
      routingSource: snapped ? "valhalla" : "direct",
      fallbackReason: null,
      waypoints,
      polyline: route.polyline,
      watchPolyline: route.watchPolyline,
      legs,
      distanceM: route.distanceM,
      elevationGainM: route.elevationGainM ?? 0,
      elevationLossM: lossOf(route),
      elevation: route.elevation ?? { source: "synthetic", distanceM: [], elevationM: [] },
    },
  };
};
