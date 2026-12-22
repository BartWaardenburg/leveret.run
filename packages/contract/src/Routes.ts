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

/** One saved GPX route in the runner's library. */
export const SavedRoute = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  distanceM: NonNegative,
  elevationGainM: NonNegative,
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
  changeSeq: Schema.Int,
}).annotate({ identifier: "SavedRoute" });

export type SavedRoute = typeof SavedRoute.Type;

/** List of saved routes returned by `GET /routes`. */
export const RouteListDocument = Schema.Struct({
  version: Version,
  routes: Schema.Array(SavedRoute),
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "RouteListDocument" });

export type RouteListDocument = typeof RouteListDocument.Type;

/** Request payload for `POST /routes`. */
export const CreateRouteRequest = Schema.Struct({
  /**
   * The identifier of the client for the new route. A repeat with the same
   * content gives the stored route, and other content conflicts. The server
   * makes an identifier when it is absent.
   */
  id: Schema.optionalKey(EntityId),
  name: Schema.NonEmptyString,
  distanceM: NonNegative,
  elevationGainM: NonNegative,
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

/** Single saved route response returned by `POST /routes`. */
export const RouteResponse = Schema.Struct({
  version: Version,
  route: SavedRoute,
}).annotate({ identifier: "RouteResponse" });

export type RouteResponse = typeof RouteResponse.Type;

/** Confirmation returned by `DELETE /routes/:routeId`. */
export const DeleteRouteResponse = Schema.Struct({
  version: Version,
  deletedRouteId: Schema.NonEmptyString,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteRouteResponse" });

export type DeleteRouteResponse = typeof DeleteRouteResponse.Type;
