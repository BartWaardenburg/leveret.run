/**
 * Saved GPX route schemas shared across the API Worker, web app, and Swift clients.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { ElevationProfile, RouteCoordinate, RoutePreference } from "./Routing.ts";
import { RUN_DOCUMENT_VERSION } from "./Runs.ts";
import { EntityId } from "./Workouts.ts";

const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());
const NonNegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Percentage = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(100),
);

/** Geometric topology of a saved route. */
export const RouteShape = Schema.Literals(["loop", "out_and_back", "point_to_point"]).annotate({
  identifier: "RouteShape",
});

export type RouteShape = typeof RouteShape.Type;

/** One labeled share in a surface or waytype breakdown. */
export const RouteBreakdownEntry = Schema.Struct({
  label: Schema.NonEmptyString,
  pct: Percentage,
}).annotate({ identifier: "RouteBreakdownEntry" });

export type RouteBreakdownEntry = typeof RouteBreakdownEntry.Type;

/** The climb of a route in metres, or `null` when no terrain or file data gives it. */
const RouteClimb = Schema.NullOr(NonNegative);

/** One saved GPX route in the runner's library. */
export const SavedRoute = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  distanceM: NonNegative,
  elevationGainM: RouteClimb,
  shape: RouteShape,
  surfaceBreakdown: Schema.Array(RouteBreakdownEntry),
  waytypeBreakdown: Schema.Array(RouteBreakdownEntry),
  polyline: Schema.String,
  /** The control waypoints of a drawn route. Empty for an imported route. */
  controlPoints: Schema.Array(RouteCoordinate),
  /** The line simplified for the watch, encoded with five decimals. */
  watchPolyline: Schema.String,
  /** The elevation profile, or `null` when the route has none. */
  elevation: Schema.NullOr(ElevationProfile),
  /** The paths that the runner drew the route with. Absent for an imported route. */
  preference: Schema.optionalKey(RoutePreference),
  changeSeq: Schema.Int,
}).annotate({ identifier: "SavedRoute" });

export type SavedRoute = typeof SavedRoute.Type;

/** List of saved routes returned by `GET /routes`. */
export const RouteListDocument = Schema.Struct({
  version: Version,
  routes: Schema.Array(SavedRoute),
  /**
   * The average speed of the runs of the last 90 days in metres per second. The
   * totals of a planned run use the same speed. Absent without such a run.
   */
  averageSpeedMps: Schema.optionalKey(Schema.Finite),
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "RouteListDocument" });

export type RouteListDocument = typeof RouteListDocument.Type;

/** Request payload for `POST /routes`. */
export const CreateRouteRequest = Schema.Struct({
  /**
   * The identifier of the client for the new route. A repeat with the same
   * content gives the stored route, and other content conflicts. The server
   * makes an identifier when it is absent. A new route without control points
   * gives the stored route when an imported route has the same line.
   */
  id: Schema.optionalKey(EntityId),
  name: Schema.NonEmptyString,
  distanceM: NonNegative,
  /** Absent or `null`: the climb is unknown. A Swift client leaves an unknown value out. */
  elevationGainM: Schema.optional(RouteClimb),
  shape: RouteShape,
  surfaceBreakdown: Schema.optional(Schema.Array(RouteBreakdownEntry)),
  waytypeBreakdown: Schema.optional(Schema.Array(RouteBreakdownEntry)),
  polyline: Schema.String,
  /** The control waypoints of a drawn route. */
  controlPoints: Schema.optional(Schema.Array(RouteCoordinate)),
  /** The line simplified for the watch. The API simplifies `polyline` when it is absent. */
  watchPolyline: Schema.optional(Schema.String),
  elevation: Schema.optional(Schema.NullOr(ElevationProfile)),
  preference: Schema.optional(RoutePreference),
}).annotate({ identifier: "CreateRouteRequest" });

export type CreateRouteRequest = typeof CreateRouteRequest.Type;

/** The new drawing of a route with control points. It replaces the stored drawing as a whole. */
export const RouteDrawing = Schema.Struct({
  distanceM: NonNegative,
  /** Absent or `null`: the climb is unknown. A Swift client leaves an unknown value out. */
  elevationGainM: Schema.optional(RouteClimb),
  shape: RouteShape,
  surfaceBreakdown: Schema.optional(Schema.Array(RouteBreakdownEntry)),
  waytypeBreakdown: Schema.optional(Schema.Array(RouteBreakdownEntry)),
  polyline: Schema.NonEmptyString,
  controlPoints: Schema.Array(RouteCoordinate).check(Schema.isMinLength(2)),
  /** The line simplified for the watch. The API simplifies `polyline` when it is absent. */
  watchPolyline: Schema.optional(Schema.String),
  elevation: Schema.optional(Schema.NullOr(ElevationProfile)),
  /** Absent: the stored preference stays. */
  preference: Schema.optional(RoutePreference),
}).annotate({ identifier: "RouteDrawing" });

export type RouteDrawing = typeof RouteDrawing.Type;

/** Request payload for `PATCH /routes/:routeId`. An absent key keeps the stored value. */
export const UpdateRouteRequest = Schema.Struct({
  name: Schema.optionalKey(Schema.NonEmptyString),
  /** Refused for an imported route, because it has no control points. */
  drawing: Schema.optionalKey(RouteDrawing),
  /** The `changeSeq` of the route that the client read. Another number conflicts. */
  baseChangeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).annotate({ identifier: "UpdateRouteRequest" });

export type UpdateRouteRequest = typeof UpdateRouteRequest.Type;

/** Single saved route response returned by `POST /routes` and `PATCH /routes/:routeId`. */
export const RouteResponse = Schema.Struct({
  version: Version,
  route: SavedRoute,
  /** `true` when `POST /routes` stored nothing, because an imported route has the same line. */
  deduplicated: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "RouteResponse" });

export type RouteResponse = typeof RouteResponse.Type;

/** Confirmation returned by `DELETE /routes/:routeId`. */
export const DeleteRouteResponse = Schema.Struct({
  version: Version,
  deletedRouteId: Schema.NonEmptyString,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteRouteResponse" });

export type DeleteRouteResponse = typeof DeleteRouteResponse.Type;
