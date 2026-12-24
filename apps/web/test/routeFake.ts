/** A drawn route of the library, and a router that answers for the waypoints of each request. */
import type { SavedRoute } from "@leveret/contract/Routes";
import {
  type RouteCoordinate,
  SnapRouteRequest,
  type SnapRouteResponse,
} from "@leveret/contract/Routing";
import { directRoute, encodePolyline, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Answer, type Received, sampleRoute } from "./apiFake.ts";

/** Three control points, and a line with a point between each two of them. */
export const A = { lat: 52.358, lon: 4.868 };
export const B = { lat: 52.362, lon: 4.87 };
export const C = { lat: 52.366, lon: 4.868 };
export const LINE = [A, { lat: 52.36, lon: 4.8705 }, B, { lat: 52.364, lon: 4.8705 }, C];

export const drawnRoute: SavedRoute = {
  ...sampleRoute,
  id: "route_drawn",
  name: "Dike route",
  distanceM: Math.round(pathDistanceM(LINE)),
  elevationGainM: 12,
  shape: "point_to_point",
  surfaceBreakdown: [],
  waytypeBreakdown: [],
  polyline: encodePolyline(LINE),
  watchPolyline: encodePolyline(LINE),
  controlPoints: [A, B, C],
  elevation: { source: "terrain", distanceM: [0, 400, 900], elevationM: [2, 14, 10] },
  preference: "trail",
  changeSeq: 7,
};

/** The waypoints with the point halfway each two of them, as the line of the working router. */
const withHalfway = (waypoints: ReadonlyArray<RouteCoordinate>): ReadonlyArray<RouteCoordinate> =>
  Arr.flatMap(waypoints, (to, index) => {
    const from = waypoints[index - 1];
    return from === undefined
      ? [to]
      : [{ lat: (from.lat + to.lat) / 2, lon: (from.lon + to.lon) / 2 }, to];
  });

/** The way of the router is half longer than the straight one, so a test can tell the two. */
const DETOUR = 1.5;

/** The answer of the router for waypoints. The line has a point halfway each leg. */
export const routedAnswer = (waypoints: ReadonlyArray<RouteCoordinate>): SnapRouteResponse => {
  const { distanceM, legs } = directRoute(waypoints);
  const polyline = encodePolyline(withHalfway(waypoints));
  return {
    version: 1,
    routingSource: "valhalla",
    fallbackReason: null,
    waypoints,
    polyline,
    watchPolyline: polyline,
    legs: Arr.map(legs, (leg, index) => ({
      distanceM: leg.distanceM * DETOUR,
      startIndex: 2 * index,
      endIndex: 2 * index + 2,
      snapped: true,
    })),
    distanceM: distanceM * DETOUR,
    elevationGainM: 9,
    elevationLossM: 1,
    elevation: { source: "terrain", distanceM: [0, distanceM * DETOUR], elevationM: [2, 10] },
  };
};

/** The answer of the API while the router is down: straight legs without terrain data. */
const straightAnswer = (waypoints: ReadonlyArray<RouteCoordinate>): SnapRouteResponse => {
  const { distanceM, legs, points } = directRoute(waypoints);
  const polyline = encodePolyline(points);
  return {
    version: 1,
    routingSource: "direct",
    fallbackReason: "unavailable",
    waypoints,
    polyline,
    watchPolyline: polyline,
    legs: Arr.map(legs, (leg) => ({ ...leg, snapped: false })),
    distanceM,
    elevationGainM: 0,
    elevationLossM: 0,
    elevation: { source: "synthetic", distanceM: [0, distanceM], elevationM: [0, 0] },
  };
};

/** A router for `POST /routes/snap`. A test changes its state, or holds its next answers back. */
export interface RouterFake {
  /** With `down` the API answers with straight legs, and with `fails` the API has an error. */
  state: "works" | "down" | "fails";
  /** The milliseconds before each of the next answers. A later answer comes at once. */
  delays: ReadonlyArray<number>;
  readonly answer: (request: Received) => Answer;
}

const SnapBody = Schema.fromJsonString(SnapRouteRequest);

export const routerFake = (): RouterFake => {
  const router: RouterFake = {
    state: "works",
    delays: [],
    answer: ({ body }) => {
      const { waypoints } = Effect.runSync(Effect.orDie(Schema.decodeEffect(SnapBody)(body)));
      const [delay = 0, ...later] = router.delays;
      router.delays = later;
      if (router.state === "fails") {
        return { status: 502, body: {}, delay };
      }
      const answer = router.state === "down" ? straightAnswer : routedAnswer;
      return { status: 200, body: answer(waypoints), delay };
    },
  };
  return router;
};
