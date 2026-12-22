/**
 * The routing documents: snapping control waypoints to paths, the
 * elevation of a line, and the state of the routing service
 * (docs/architecture/decisions/0007-maps-and-routes.md).
 */
import * as Schema from "effect/Schema";

/** The version of the routing documents. */
export const ROUTING_DOCUMENT_VERSION = 1;

/** The fewest control waypoints of a snap request. */
export const MIN_ROUTE_WAYPOINTS = 2;

/** The most control waypoints of a snap request. */
export const MAX_ROUTE_WAYPOINTS = 50;

/** The most points of a line in an elevation request. */
export const MAX_ELEVATION_POINTS = 5000;

const Version = Schema.Literal(ROUTING_DOCUMENT_VERSION);
const NonNegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Latitude = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(-90),
  Schema.isLessThanOrEqualTo(90),
);
const Longitude = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(-180),
  Schema.isLessThanOrEqualTo(180),
);

/** A position in degrees. */
export const RouteCoordinate = Schema.Struct({ lat: Latitude, lon: Longitude }).annotate({
  identifier: "RouteCoordinate",
});

export type RouteCoordinate = typeof RouteCoordinate.Type;

/** The paths that the router prefers: paved paths and roads, or tracks and trails. */
export const RoutePreference = Schema.Literals(["pedestrian", "trail"]).annotate({
  identifier: "RoutePreference",
});

export type RoutePreference = typeof RoutePreference.Type;

/** The router that made a line: Valhalla, or straight legs between the waypoints. */
export const RoutingSource = Schema.Literals(["valhalla", "direct"]).annotate({
  identifier: "RoutingSource",
});

export type RoutingSource = typeof RoutingSource.Type;

/** Why the line is direct: no router is configured, or the router did not answer. */
export const RoutingFallbackReason = Schema.Literals(["unconfigured", "unavailable"]).annotate({
  identifier: "RoutingFallbackReason",
});

export type RoutingFallbackReason = typeof RoutingFallbackReason.Type;

/**
 * The source of an elevation profile: terrain data, a GPX file, or the
 * synthetic profile of a stack without terrain data. A synthetic profile
 * is not terrain, so a client shows no climb for it.
 */
export const ElevationSource = Schema.Literals(["terrain", "synthetic", "file"]).annotate({
  identifier: "ElevationSource",
});

export type ElevationSource = typeof ElevationSource.Type;

/** An elevation profile: two columns of the same length, in metres. */
export const ElevationProfile = Schema.Struct({
  source: ElevationSource,
  /** The distance from the start of each sample. */
  distanceM: Schema.Array(NonNegative),
  /** The elevation of each sample. */
  elevationM: Schema.Array(Schema.Finite),
})
  .check(
    Schema.makeFilter((profile) =>
      profile.elevationM.length === profile.distanceM.length
        ? undefined
        : {
            path: ["elevationM"],
            issue: "elevationM must hold one value for each value of distanceM",
          },
    ),
  )
  .annotate({ identifier: "ElevationProfile" });

export type ElevationProfile = typeof ElevationProfile.Type;

/** The payload of `POST /routes/snap`. */
export const SnapRouteRequest = Schema.Struct({
  /** The control waypoints, 2 to 50. */
  waypoints: Schema.Array(RouteCoordinate),
  preference: RoutePreference,
  snapToPaths: Schema.Boolean,
}).annotate({ identifier: "SnapRouteRequest" });

export type SnapRouteRequest = typeof SnapRouteRequest.Type;

/** One leg of a route, between two control waypoints. */
export const RouteLeg = Schema.Struct({
  distanceM: NonNegative,
  /** The index of the first point of the leg in the decoded polyline. */
  startIndex: Schema.Int,
  /** The index of the last point of the leg in the decoded polyline. */
  endIndex: Schema.Int,
  /** The router snapped the leg to paths. */
  snapped: Schema.Boolean,
}).annotate({ identifier: "RouteLeg" });

export type RouteLeg = typeof RouteLeg.Type;

/** The answer of `POST /routes/snap`. */
export const SnapRouteResponse = Schema.Struct({
  version: Version,
  /** `valhalla` when one leg or more is snapped. */
  routingSource: RoutingSource,
  fallbackReason: Schema.NullOr(RoutingFallbackReason),
  /** The waypoints at their snapped positions. */
  waypoints: Schema.Array(RouteCoordinate),
  /** The joined line, encoded with five decimals. */
  polyline: Schema.String,
  /** The line simplified for the watch at 2.5 m, encoded with five decimals. */
  watchPolyline: Schema.String,
  legs: Schema.Array(RouteLeg),
  distanceM: NonNegative,
  elevationGainM: NonNegative,
  elevationLossM: NonNegative,
  elevation: ElevationProfile,
}).annotate({ identifier: "SnapRouteResponse" });

export type SnapRouteResponse = typeof SnapRouteResponse.Type;

/** The payload of `POST /routes/elevation`. */
export const RouteElevationRequest = Schema.Struct({
  /** The line, encoded with five decimals, 2 to 5000 points. */
  polyline: Schema.String,
  /** The elevation of each point from a GPX file, in metres, when the file has them. */
  elevationM: Schema.optional(Schema.Array(Schema.NullOr(Schema.Finite))),
}).annotate({ identifier: "RouteElevationRequest" });

export type RouteElevationRequest = typeof RouteElevationRequest.Type;

/** The answer of `POST /routes/elevation`. */
export const RouteElevationResponse = Schema.Struct({
  version: Version,
  routingSource: RoutingSource,
  fallbackReason: Schema.NullOr(RoutingFallbackReason),
  elevationGainM: NonNegative,
  elevationLossM: NonNegative,
  elevation: ElevationProfile,
}).annotate({ identifier: "RouteElevationResponse" });

export type RouteElevationResponse = typeof RouteElevationResponse.Type;

/** The state of the routing service. */
export const RouterState = Schema.Literals([
  "ready",
  "starting",
  "unavailable",
  "unconfigured",
]).annotate({ identifier: "RouterState" });

export type RouterState = typeof RouterState.Type;

/** The answer of `GET /routes/router`. */
export const RouterStatus = Schema.Struct({
  version: Version,
  configured: Schema.Boolean,
  state: RouterState,
}).annotate({ identifier: "RouterStatus" });

export type RouterStatus = typeof RouterStatus.Type;
