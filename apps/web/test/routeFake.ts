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

/**
 * The answer of the router for waypoints. The line of a router that works has
 * a point halfway each leg. A router that is down gives straight legs without
 * terrain data.
 */
export const routedAnswer = (
  waypoints: ReadonlyArray<RouteCoordinate>,
  isDown = false,
): SnapRouteResponse => {
  const { distanceM, legs, points } = directRoute(waypoints);
  const polyline = encodePolyline(isDown ? points : withHalfway(waypoints));
  return {
    version: 1,
    routingSource: isDown ? "direct" : "valhalla",
    fallbackReason: isDown ? "unavailable" : null,
    waypoints,
    polyline,
    watchPolyline: polyline,
    legs: Arr.map(legs, (leg, index) =>
      isDown
        ? { ...leg, snapped: false }
        : { ...leg, startIndex: 2 * index, endIndex: 2 * index + 2, snapped: true },
    ),
    distanceM,
    elevationGainM: 9,
    elevationLossM: 1,
    elevation: {
      source: isDown ? "synthetic" : "terrain",
      distanceM: [0, distanceM],
      elevationM: [2, 10],
    },
  };
};

/** A router for `POST /routes/snap`. A test stops it, or holds its next answers back. */
export interface RouterFake {
  isDown: boolean;
  /** The milliseconds before each of the next answers. A later answer comes at once. */
  delays: ReadonlyArray<number>;
  readonly answer: (request: Received) => Answer;
}

const SnapBody = Schema.fromJsonString(SnapRouteRequest);

export const routerFake = (): RouterFake => {
  const router: RouterFake = {
    isDown: false,
    delays: [],
    answer: ({ body }) => {
      const { waypoints } = Effect.runSync(Effect.orDie(Schema.decodeEffect(SnapBody)(body)));
      const [delay = 0, ...later] = router.delays;
      router.delays = later;
      return { status: 200, body: routedAnswer(waypoints, router.isDown), delay };
    },
  };
  return router;
};
